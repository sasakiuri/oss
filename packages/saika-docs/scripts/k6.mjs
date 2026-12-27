// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { previewAuthentication, startServer } from './server.mjs';

const buildContext = fileURLToPath(new URL('../tests/load/runtime/', import.meta.url));

export function loadConfiguration(mode, env) {
  if (!['smoke', 'load'].includes(mode)) throw new Error('Select smoke or load.');
  const smoke = mode === 'smoke';
  const required = (key) => {
    if (!env[key]) throw new Error(`${key} is required for an explicitly targeted load test.`);
    return env[key];
  };
  const positiveInteger = (key) => {
    const value = Number(required(key));
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer.`);
    return value;
  };
  let baseUrl;
  if (!smoke) {
    const url = new URL(required('DOCS_LOAD_BASE_URL'));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new Error('DOCS_LOAD_BASE_URL must be an HTTP(S) URL without credentials, query or fragment.');
    baseUrl = url.href.replace(/\/$/, '');
  }
  const { headers } = previewAuthentication(baseUrl ?? 'http://127.0.0.1', env);
  const authorization = smoke ? '' : (headers.Authorization ?? '');
  const thresholds = { checks: ['rate==1'], http_req_failed: ['rate==0'] };
  if (smoke) thresholds.iterations = ['count==5'];
  else {
    const p95 = positiveInteger('DOCS_LOAD_P95_MS');
    thresholds['http_req_duration{name:health}'] = [`p(95)<${p95}`];
    thresholds['http_req_duration{name:search-index}'] = [`p(95)<${p95}`];
    thresholds.dropped_iterations = ['count==0'];
  }
  return {
    baseUrl,
    authorization,
    options: {
      maxRedirects: 0,
      thresholds,
      scenarios: smoke
        ? { smoke: { executor: 'shared-iterations', vus: 1, iterations: 5, maxDuration: '1m' } }
        : {
            load: {
              executor: 'constant-arrival-rate',
              rate: positiveInteger('DOCS_LOAD_RATE'),
              timeUnit: '1s',
              duration: required('DOCS_LOAD_DURATION'),
              preAllocatedVUs: positiveInteger('DOCS_LOAD_VUS'),
            },
          },
    },
  };
}

// k6 exposes environment variables to the test script. Keep build secrets and
// inherited debug, redirect and TLS settings out of both execution modes.
function runtimeEnvironment(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        /^(PATH|HOME|LANG|TMPDIR|TEMP|TMP|SYSTEMROOT|USERPROFILE|APPDATA|LOCALAPPDATA|SSL_CERT_FILE|SSL_CERT_DIR)$/i.test(
          key,
        ) ||
        (!env.K6_BINARY && /^(DOCKER_.+|XDG_RUNTIME_DIR|SSH_AUTH_SOCK)$/i.test(key)),
    ),
  );
}

// Keep the Go runtime and libraries independently patchable. Only run the image just built.
export async function buildLoadImage(env, execute = promisify(execFile)) {
  if (env.K6_BINARY) return;
  const { stdout } = await execute('docker', ['build', '--quiet', '--load', buildContext], {
    env: runtimeEnvironment(env),
  });
  const image = stdout.trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('Missing or invalid k6 image ID.');
  return image;
}

export function loadRunner(mode, configuration, env, server, image) {
  const inputs = {
    DOCS_LOAD_BASE_URL: mode === 'smoke' ? server.url : configuration.baseUrl,
    DOCS_LOAD_AUTHORIZATION: mode === 'smoke' ? (server.headers.Authorization ?? '') : configuration.authorization,
    DOCS_LOAD_OPTIONS: JSON.stringify(configuration.options),
    DOCS_LOAD_PROFILE: mode,
  };
  const runArgs = [
    'run',
    '--address=',
    '--no-usage-report',
    '--insecure-skip-tls-verify=false',
    '--max-redirects=0',
    '-',
  ];
  return {
    command: env.K6_BINARY || 'docker',
    env: { ...runtimeEnvironment(env), ...inputs },
    args: env.K6_BINARY
      ? runArgs
      : [
          'run',
          '--pull=never',
          '--rm',
          '--interactive',
          '--read-only',
          '--cap-drop=ALL',
          '--security-opt=no-new-privileges',
          '--network=host',
          ...Object.keys(inputs).flatMap((key) => ['--env', key]),
          image,
          ...runArgs,
        ],
  };
}

async function run(mode) {
  const configuration = loadConfiguration(mode, process.env);
  const image = await buildLoadImage(process.env);
  // Feed the self-contained script on stdin instead of mounting the workspace and its .env files.
  const script = await open(new URL('../tests/load/docs.js', import.meta.url), 'r');
  let server;
  try {
    if (mode === 'smoke') server = await startServer(5188);
    const { command, args, env } = loadRunner(mode, configuration, process.env, server, image);
    const child = spawn(command, args, { stdio: [script.fd, 'inherit', 'inherit'], env });
    const stop = () => child.kill('SIGTERM');
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code) => resolve(code ?? 1));
      });
      process.exitCode = code;
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  } finally {
    server?.close();
    await script.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run(process.argv[2]);
