// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { requireListenerRuntime, requireOfficeRuntime } from '../src/app/office-runtime.mjs';
import { startBookStatusDisplay } from '../src/book-status-display.mjs';
import { startNode } from '../src/main.mjs';

import { startTestNode } from './support/node-harness.mjs';
import { testDirectory } from './support/work-dir.mjs';

test('office builds and checks require a patched stable Node.js 24 release', () => {
  for (const version of ['24.24.0', '24.24.1', '24.25.0']) requireOfficeRuntime(version);
  for (const version of ['23.99.0', '24.16.0', '24.22.3', '24.23.9', '24.24.0-rc.1', '24.24', '25.0.0']) {
    assert.throws(() => requireOfficeRuntime(version), /24\.24\.0/, version);
  }
});

test('only explicit local development listeners can use the workspace runtime', () => {
  for (const host of ['127.0.0.1', '::1']) requireListenerRuntime('24.16.0', host);
  for (const host of ['localhost', 'office.example', '0.0.0.0', '::', '192.0.2.1']) {
    assert.throws(() => requireListenerRuntime('24.16.0', host), /24\.24\.0/, host);
    requireListenerRuntime('24.24.0', host);
  }
});

test('a network listener on an outdated runtime is rejected before opening the ledger', async (t) => {
  const node = await startTestNode(t, { mode: null, config: { host: '192.0.2.1' } });
  writeFileSync(node.filename, JSON.stringify(node.config));
  t.mock.property(process.versions, 'node', '24.16.0');
  assert.throws(() => startNode(node.filename), /24\.24\.0/);
  assert.equal(existsSync(join(node.dir, node.config.database)), false);
});

test('the display checks its listener before opening a publication source or starting the poller', (t) => {
  const file = join(testDirectory(t, 'display-runtime'), 'display.json');
  const start = (host, port) => {
    writeFileSync(file, JSON.stringify({ publicationId: randomUUID(), host, port }));
    startBookStatusDisplay(file);
  };
  t.mock.property(process.versions, 'node', '24.16.0');
  for (const host of ['0.0.0.0', '::', 'localhost', 'office.example'])
    assert.throws(() => start(host, 8444), /24\.24\.0/, host);
  for (const host of [undefined, '127.0.0.1', '::1'])
    assert.throws(() => start(host, undefined), /Configure one publication source/);
  t.mock.restoreAll();
  t.mock.property(process.versions, 'node', '24.24.0');
  assert.throws(() => start('office.example', 0), /Configure one publication source/);
});

test('the display rejects invalid addresses and ports before acquiring any resources', (t) => {
  const file = join(testDirectory(t, 'display-address'), 'display.json');
  for (const settings of [
    { host: '' },
    { host: 123 },
    { port: -1 },
    { port: 65536 },
    { port: 1.5 },
    { port: 'path' },
  ]) {
    writeFileSync(file, JSON.stringify({ publicationId: randomUUID(), ...settings }));
    assert.throws(() => startBookStatusDisplay(file), /Specify a listening host and port/);
  }
});
