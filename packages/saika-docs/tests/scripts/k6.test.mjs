// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildLoadImage, loadConfiguration, loadRunner } from '../../scripts/k6.mjs';

const image = `sha256:${'a'.repeat(64)}`;

const targeted = {
  DOCS_LOAD_BASE_URL: 'https://preview.example.test/manuals/',
  DOCS_LOAD_RATE: '2',
  DOCS_LOAD_DURATION: '30s',
  DOCS_LOAD_VUS: '3',
  DOCS_LOAD_P95_MS: '500',
};

test('builds only the k6 runtime without preview credentials and skips Docker for an explicit binary', async () => {
  const env = { ...targeted, PREVIEW_AUTH_PASSWORD: 'test-only-password', DOCKER_CONTEXT: 'local', PATH: 'bin' };
  const built = await buildLoadImage(env, async (command, args, options) => {
    assert.equal(command, 'docker');
    assert.deepEqual(args.slice(0, -1), ['build', '--quiet', '--load']);
    assert.ok(args.at(-1).replaceAll('\\', '/').endsWith('/tests/load/runtime/'));
    assert.deepEqual(options.env, { DOCKER_CONTEXT: 'local', PATH: 'bin' });
    return { stdout: `${image}\n` };
  });
  assert.equal(built, image);
  assert.equal(await buildLoadImage({ ...env, K6_BINARY: 'k6' }, assert.fail), undefined);
});

test('requires an immutable image ID from a successful local build', async () => {
  for (const stdout of ['', 'grafana/k6:latest', '--privileged', image.slice(0, -1), `${image}\nother`]) {
    await assert.rejects(
      buildLoadImage({}, async () => ({ stdout })),
      /image ID/,
    );
  }
  await assert.rejects(
    buildLoadImage({}, async () => {
      throw new Error('build failed');
    }),
    /build failed/,
  );
});

test('the Docker and native runners accept only the script and the required load inputs', () => {
  const env = {
    ...targeted,
    DOCS_PREVIEW_AUTH: '1',
    PREVIEW_AUTH_USER: 'preview',
    PREVIEW_AUTH_PASSWORD: 'test-only-password',
    AXIOM_TOKEN: 'private',
    SENTRY_AUTH_TOKEN: 'private',
    K6_INSECURE_SKIP_TLS_VERIFY: 'true',
    K6_HTTP_DEBUG: 'full',
    K6_MAX_REDIRECTS: '3',
    DOCKER_CONTEXT: 'local',
    Path: 'runtime',
  };
  const local = { url: 'http://127.0.0.1:5188/manuals', headers: { Authorization: 'Basic ephemeral' } };
  const smoke = loadConfiguration('smoke', env);
  const docker = loadRunner('smoke', smoke, env, local, image);
  const native = loadRunner('load', loadConfiguration('load', env), { ...env, K6_BINARY: 'k6' });
  assert.equal(docker.env.DOCS_LOAD_BASE_URL, local.url);
  assert.equal(docker.env.DOCS_LOAD_AUTHORIZATION, local.headers.Authorization);
  assert.equal(loadRunner('smoke', smoke, env, { ...local, headers: {} }, image).env.DOCS_LOAD_AUTHORIZATION, '');
  assert.notEqual(native.env.DOCS_LOAD_AUTHORIZATION, local.headers.Authorization);
  assert.equal(native.env.DOCS_LOAD_BASE_URL, 'https://preview.example.test/manuals');
  assert.equal(docker.command, 'docker');
  assert.equal(docker.env.DOCKER_CONTEXT, 'local');
  assert.equal(native.command, 'k6');
  assert.equal(native.env.DOCKER_CONTEXT, undefined);
  assert.ok(docker.args.includes(image));
  assert.ok(docker.args.includes('--pull=never'));
  assert.ok(docker.args.includes('--read-only'));
  assert.ok(docker.args.includes('--cap-drop=ALL'));
  assert.ok(docker.args.includes('--security-opt=no-new-privileges'));
  assert.ok(!docker.args.some((value) => /^(-v|--volume|--mount)/.test(value)));
  const inputs = ['DOCS_LOAD_BASE_URL', 'DOCS_LOAD_AUTHORIZATION', 'DOCS_LOAD_OPTIONS', 'DOCS_LOAD_PROFILE'];
  assert.deepEqual(
    docker.args.filter((_, i, args) => args[i - 1] === '--env'),
    inputs,
  );
  for (const runner of [native, docker]) {
    assert.deepEqual(
      Object.keys(runner.env).filter((name) => !['Path', 'DOCKER_CONTEXT'].includes(name)),
      inputs,
    );
    assert.equal(runner.env.Path, 'runtime');
    assert.match(runner.env.DOCS_LOAD_AUTHORIZATION, /^Basic /);
    assert.ok(!runner.args.includes(runner.env.DOCS_LOAD_AUTHORIZATION));
    assert.equal(runner.args.at(-1), '-');
    assert.ok(runner.args.includes('--insecure-skip-tls-verify=false'));
    assert.ok(runner.args.includes('--max-redirects=0'));
    assert.ok(runner.args.includes('--no-usage-report'));
  }
});

test('smoke uses a bounded local scenario even when a remote target is in the environment', () => {
  const configuration = loadConfiguration('smoke', targeted);
  assert.equal(configuration.baseUrl, undefined);
  assert.deepEqual(configuration.options.scenarios.smoke, {
    executor: 'shared-iterations',
    vus: 1,
    iterations: 5,
    maxDuration: '1m',
  });
  assert.equal(configuration.options.thresholds['http_req_duration{name:search-index}'], undefined);
});

test('load requires an explicit target, workload and latency budget', () => {
  for (const key of Object.keys(targeted)) {
    const env = { ...targeted };
    delete env[key];
    assert.throws(() => loadConfiguration('load', env), new RegExp(key));
  }
  const configuration = loadConfiguration('load', targeted);
  assert.equal(configuration.baseUrl, 'https://preview.example.test/manuals');
  assert.equal(configuration.options.scenarios.load.rate, 2);
  assert.deepEqual(configuration.options.thresholds['http_req_duration{name:search-index}'], ['p(95)<500']);
  assert.deepEqual(configuration.options.thresholds.dropped_iterations, ['count==0']);
  assert.equal(configuration.options.maxRedirects, 0);
});

test('load rejects malformed targets and non-positive or fractional workloads', () => {
  for (const url of ['file:///tmp/docs', 'https://user:secret@example.test', 'https://example.test/?page=1'])
    assert.throws(() => loadConfiguration('load', { ...targeted, DOCS_LOAD_BASE_URL: url }), /HTTP\(S\) URL/);
  for (const key of ['DOCS_LOAD_RATE', 'DOCS_LOAD_VUS', 'DOCS_LOAD_P95_MS'])
    for (const value of ['0', '-1', '1.5', 'invalid'])
      assert.throws(() => loadConfiguration('load', { ...targeted, [key]: value }), /positive integer/);
});

test('preview Basic authentication uses the existing environment contract', () => {
  assert.throws(() => loadConfiguration('smoke', { DOCS_PREVIEW_AUTH: '1' }), /PREVIEW_AUTH_USER/);
  const env = {
    ...targeted,
    DOCS_PREVIEW_AUTH: '1',
    PREVIEW_AUTH_USER: 'preview-test',
    PREVIEW_AUTH_PASSWORD: 'test-only-password',
  };
  assert.equal(loadConfiguration('smoke', env).authorization, '');
  const configuration = loadConfiguration('load', env);
  assert.equal(
    configuration.authorization,
    `Basic ${Buffer.from('preview-test:test-only-password').toString('base64')}`,
  );
});

test('sends usable preview credentials only to HTTPS or loopback targets', () => {
  const auth = { ...targeted, DOCS_PREVIEW_AUTH: '1', PREVIEW_AUTH_USER: 'preview', PREVIEW_AUTH_PASSWORD: 'fixture' };
  for (const url of ['http://preview.example.test', 'http://localhost.example.test']) {
    assert.throws(() => loadConfiguration('load', { ...auth, DOCS_LOAD_BASE_URL: url }), /HTTPS/);
  }
  for (const url of ['http://127.0.0.1:5100', 'http://[::1]:5100', targeted.DOCS_LOAD_BASE_URL]) {
    assert.match(loadConfiguration('load', { ...auth, DOCS_LOAD_BASE_URL: url }).authorization, /^Basic /);
  }
  for (const value of [' ', 'name:extra', 'name\n']) {
    assert.throws(() => loadConfiguration('load', { ...auth, PREVIEW_AUTH_USER: value }), /PREVIEW_AUTH_USER/);
  }
  assert.throws(() => loadConfiguration('smoke', { ...auth, PREVIEW_AUTH_PASSWORD: '\t' }), /PREVIEW_AUTH_PASSWORD/);
});
