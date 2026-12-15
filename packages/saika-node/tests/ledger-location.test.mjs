// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkLinuxLedgerMount, localLedgerPath } from '../src/ledger-location.mjs';
import { NodeStore } from '../src/node-store.mjs';

test('checks the actual containing mount of a local path before creating a ledger or lease', (t) => {
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'ledger-location-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = join(dir, 'meet.sqlite');
  assert.equal(localLedgerPath(ledger), join(realpathSync.native(dir), 'meet.sqlite'));
  assert.deepEqual(readdirSync(dir), []);
  const db = new NodeStore({ workspaceId: randomUUID(), meetId: randomUUID(), database: ledger, mode: 'ACTIVE' });
  db.close();
  assert.ok(readdirSync(dir).includes('meet.sqlite'));
});

test('refuses an NFS or SMB filesystem and distinguishes remote and local mounts under the same directory', () => {
  const mounts = () =>
    [
      '1 0 8:1 / / rw - ext4 /dev/root rw',
      '2 1 0:2 / /records/shared\\040folder rw - fuse.sshfs synthetic rw',
      '3 2 0:3 / /records/shared\\040folder/local rw - fuse.local synthetic rw',
      '4 1 0:4 / /records/remote rw - lustre synthetic rw',
    ].join('\n');
  for (const type of [0x6969n, 0x517bn, 0xff534d42n, 0xfe534d42n])
    assert.throws(() => checkLinuxLedgerMount('/records', type, mounts), /local disk.*venue synchronization/i);
  assert.throws(() => checkLinuxLedgerMount('/records/shared folder/meet', 0x65735546n, mounts), /local disk/);
  assert.throws(() => checkLinuxLedgerMount('/records/remote', 0xbd00bd0n, mounts), /local disk/);
  assert.doesNotThrow(() => checkLinuxLedgerMount('/records/shared folder/local/meet', 0x65735546n, mounts));
  assert.doesNotThrow(() => checkLinuxLedgerMount('/records/remote-copy/meet', 0xef53n, mounts));
});

test(
  'Windows refuses UNC ledgers before attempting to start in any mode',
  { skip: process.platform !== 'win32' },
  () => {
    for (const database of [
      String.raw`\\fixture.invalid\share\ledger.sqlite`,
      String.raw`\\?\UNC\fixture.invalid\share\ledger.sqlite`,
    ]) {
      for (const mode of ['ACTIVE', 'RECOVERY', 'REPLAY'])
        assert.throws(
          () => new NodeStore({ workspaceId: randomUUID(), meetId: randomUUID(), database, mode }),
          /local disk.*venue synchronization/i,
        );
    }
  },
);
