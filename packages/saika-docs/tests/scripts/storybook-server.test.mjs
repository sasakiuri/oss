// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { startStorybookServer } from '../../scripts/lib/storybook-server.mjs';

test('each Storybook test run serves only its own build on loopback and releases its socket', async (t) => {
  const ports = new Set();
  const servers = [];
  for (const name of ['first', 'second']) {
    const directory = await mkdtemp(join(tmpdir(), 'saika-stories-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await assert.rejects(startStorybookServer(directory), /Storybook build/);
    await writeFile(join(directory, 'index.json'), JSON.stringify({ name }));
    const server = await startStorybookServer(directory);
    t.after(() => server.close());
    servers.push(server);
    const url = new URL(server.url);
    assert.equal(url.hostname, '127.0.0.1');
    assert.ok(url.port);
    ports.add(url.port);
    const response = await fetch(server.url + '/index.json', { headers: { Origin: 'https://example.test' } });
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(await response.json(), { name });
    assert.equal((await fetch(server.url + '/package.json')).status, 404);
  }
  assert.equal(ports.size, 2);
  for (const server of servers) {
    await server.close();
    await assert.rejects(fetch(server.url + '/index.json'));
  }
});

test('the Storybook server refuses linked assets', { skip: process.platform === 'win32' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'saika-stories-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'index.json'), '{}');
  await symlink('index.json', join(directory, 'alias.json'));
  await assert.rejects(startStorybookServer(directory), /Unsupported symlink/);
});
