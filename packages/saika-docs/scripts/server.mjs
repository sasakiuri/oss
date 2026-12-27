// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { setTimeout } from 'node:timers/promises';

const require = createRequire(import.meta.url);

/** @param {string} value */
export function previewPort(value) {
  const port = /^(?:tcp:\/\/127\.0\.0\.1:)?([1-9]\d{0,4})$/.exec(value)?.[1];
  if (!port || Number(port) > 65535) throw new Error('A loopback preview port is required.');
  return Number(port);
}

/**
 * @param {string} base
 * @param {Record<string,string | undefined>} [env]
 */
export function previewAuthentication(base, env = process.env) {
  /** @type {Record<string,string>} */
  const headers = {};
  if (env.DOCS_PREVIEW_AUTH !== '1') return { headers, httpCredentials: undefined };
  const url = new URL(base);
  const local = url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (!local && url.protocol !== 'https:') throw new Error('Preview authentication requires HTTPS outside loopback.');
  const username = env.PREVIEW_AUTH_USER;
  const password = env.PREVIEW_AUTH_PASSWORD;
  if (!username?.trim() || /[:\p{Cc}]/u.test(username) || !password?.trim() || /\p{Cc}/u.test(password))
    throw new Error('Preview authentication requires valid PREVIEW_AUTH_USER and PREVIEW_AUTH_PASSWORD.');
  headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  return { headers, httpCredentials: { origin: url.origin, username, password } };
}

/** Fail before polling a service already listening on the requested port.
 * @param {number} port
 */
async function checkPort(port) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}

/**
 * Starts the Next.js server or serves the static directory and waits until the server answers.
 * @param {number} port
 * @param {'next'|'static'} [kind]
 */
export async function startServer(port, kind = 'next', directory = 'out') {
  const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? '';
  if (basePath && !/^(?:\/[a-zA-Z0-9_-]+)+$/.test(basePath)) throw new Error('Invalid preview base path');
  port = previewPort(String(port));
  const url = `http://127.0.0.1:${port}${basePath}`;
  // A port check cannot reserve the listener for the child. Never use deployment
  // credentials on this loopback connection, even if another listener wins the race.
  const protect = kind === 'next' && !!previewAuthentication(url).httpCredentials;
  const env = {
    ...process.env,
    PREVIEW_AUTH_USER: protect ? 'local-preview' : '',
    PREVIEW_AUTH_PASSWORD: protect ? randomUUID() : '',
  };
  const { httpCredentials, headers } = previewAuthentication(url, protect ? env : {});
  await checkPort(port);
  const command =
    kind === 'next'
      ? [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)]
      : [require.resolve('./serve-static.mjs'), '--preview', directory, `tcp://127.0.0.1:${port}`];
  const child = spawn(process.execPath, command, { stdio: 'inherit', env });

  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null || child.signalCode)
      throw new Error(`Server exited with ${child.exitCode ?? child.signalCode}`);
    try {
      const response = await fetch(url + '/', {
        headers,
        redirect: kind === 'static' ? 'follow' : 'manual',
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) return { url, headers, httpCredentials, close: () => child.kill() };
    } catch {
      /* Startup is bounded by the loop. */
    }
    await setTimeout(250);
  }
  child.kill();
  throw new Error('Server startup timed out');
}

/** @typedef {Awaited<ReturnType<typeof startServer>>} DocsServer */
