// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { inventory, sha256, verifyArtifact } from '../../scripts/lib/artifact.mjs';
import { previewAuthentication, previewPort, startServer } from '../../scripts/server.mjs';

test('preview binds only to a loopback port, and browser credentials have an exact origin', () => {
  assert.equal(previewPort('4175'), 4175);
  assert.equal(previewPort('tcp://127.0.0.1:4175'), 4175);
  for (const value of ['0', '65536', 'tcp://0.0.0.0:4175', '4175@other.test']) {
    assert.throws(() => previewPort(value), /loopback/);
  }
  const { httpCredentials } = previewAuthentication('http://127.0.0.1:4175/docs', {
    DOCS_PREVIEW_AUTH: '1',
    PREVIEW_AUTH_USER: 'preview',
    PREVIEW_AUTH_PASSWORD: 'fixture',
  });
  assert.equal(httpCredentials.origin, 'http://127.0.0.1:4175');
});

test('the static preview does not send Basic credentials to an unauthenticated server', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'saika-local-preview-'));
  const env = {
    DOCS_PREVIEW_AUTH: '1',
    PREVIEW_AUTH_USER: 'tester',
    PREVIEW_AUTH_PASSWORD: 'test-only',
    NEXT_PUBLIC_BASE_PATH: '',
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  let running;
  t.after(async () => {
    running?.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  process.env.NEXT_PUBLIC_BASE_PATH = '@other.test';
  await assert.rejects(startServer(4175), /preview base path/);
  process.env.NEXT_PUBLIC_BASE_PATH = '';
  let connections = 0;
  const occupied = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  await new Promise((resolve) => occupied.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(startServer(occupied.address().port), { code: 'EADDRINUSE' });
    await assert.rejects(startServer(occupied.address().port, 'static', root), { code: 'EADDRINUSE' });
    process.env.DOCS_PREVIEW_AUTH = '0';
    await assert.rejects(startServer(occupied.address().port), { code: 'EADDRINUSE' });
    assert.equal(connections, 0);
    process.env.DOCS_PREVIEW_AUTH = '1';
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
  }
  await writeFile(path.join(root, 'index.html'), 'public static export');
  running = await startServer(await freePort(), 'static', root);
  assert.deepEqual(running.headers, {});
  assert.equal(running.httpCredentials, undefined);
});

test('the static server launches its installed CLI and serves the selected directory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'saika-static-server-'));
  const previousBase = process.env.NEXT_PUBLIC_BASE_PATH;
  const previousPreview = process.env.DOCS_PREVIEW_AUTH;
  let running;
  try {
    process.env.NEXT_PUBLIC_BASE_PATH = '';
    process.env.DOCS_PREVIEW_AUTH = '0';
    await writeFile(path.join(root, 'index.html'), '<!doctype html><title>Saika static fixture</title>');
    const port = await freePort();
    running = await startServer(port, 'static', root);
    const response = await fetch(running.url);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Saika static fixture/);
  } finally {
    running?.close();
    if (previousBase === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH;
    else process.env.NEXT_PUBLIC_BASE_PATH = previousBase;
    if (previousPreview === undefined) delete process.env.DOCS_PREVIEW_AUTH;
    else process.env.DOCS_PREVIEW_AUTH = previousPreview;
    await rm(root, { recursive: true, force: true });
  }
});

async function freePort() {
  const reservation = createServer();
  await new Promise((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  return port;
}

test('preview serves nested pages and assets at the exported base without changing the artifact', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'saika-prefixed-preview-'));
  const base = '/saika/manual';
  const previous = process.env.NEXT_PUBLIC_BASE_PATH;
  let running;
  t.after(async () => {
    running?.close();
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH;
    else process.env.NEXT_PUBLIC_BASE_PATH = previous;
    await rm(root, { recursive: true, force: true });
  });
  delete process.env.NEXT_PUBLIC_BASE_PATH;
  await mkdir(path.join(root, 'lane'));
  await writeFile(path.join(root, 'index.html'), '<h1>Saika</h1>');
  await writeFile(path.join(root, 'lane', 'index.html'), '<h1>Lane</h1>');
  await writeFile(path.join(root, 'sw-register.js'), '/* registration */');
  await writeFile(path.join(root, 'manifest.webmanifest'), JSON.stringify({ scope: base + '/' }));
  const files = await inventory(root);
  const manifest = { files, treeHash: sha256(JSON.stringify(files)) };
  await writeFile(path.join(root, 'artifact-manifest.json'), JSON.stringify(manifest));
  running = await startServer(await freePort(), 'static', root);
  for (const [route, content] of [
    ['/', '<h1>Saika</h1>'],
    ['/lane/', '<h1>Lane</h1>'],
    ['/sw-register.js', '/* registration */'],
  ]) {
    const response = await fetch(running.url + base + route);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), content);
  }
  assert.equal((await fetch(running.url + base + '-other/')).status, 404);
  assert.deepEqual(await verifyArtifact(root), manifest);
  const outside = await mkdtemp(path.join(tmpdir(), 'saika-unpublished-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, 'index.html'), 'not published');
  await symlink(outside, path.join(root, 'external'), 'junction');
  assert.equal((await fetch(running.url + base + '/external/')).status, 404);
});
