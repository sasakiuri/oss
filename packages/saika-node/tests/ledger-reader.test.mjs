// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { NodeStore } from '../src/app/node-store.mjs';
import { openLedgerReader } from '../src/ledger/ledger-format.mjs';

import { testDirectory } from './support/work-dir.mjs';

function ledger(t) {
  const database = join(testDirectory(t, 'reader'), 'ledger.sqlite');
  const config = { database, workspaceId: randomUUID(), meetId: randomUUID(), mode: 'ACTIVE', blobQuotaBytes: 1024 };
  new NodeStore(config).close();
  return database;
}

test('a ledger reader is query-only and refuses unsafe schema constructs', (t) => {
  const database = ledger(t);
  const planted = new DatabaseSync(database);
  try {
    planted.exec('CREATE VIEW planted_table_list AS SELECT name FROM pragma_table_list');
  } finally {
    planted.close();
  }
  const db = openLedgerReader(database);
  try {
    assert.equal(db.prepare('PRAGMA query_only').get().query_only, 1);
    assert.equal(db.prepare('PRAGMA trusted_schema').get().trusted_schema, 0);
    assert.throws(() => db.exec('DELETE FROM installation'), /readonly|query_only/);
    assert.throws(() => db.prepare('SELECT * FROM planted_table_list').all(), /unsafe use of virtual table/);
  } finally {
    db.close();
  }
});

test('an immutable ledger reader leaves no journal files beside the snapshot', (t) => {
  const database = ledger(t);
  for (const suffix of ['-wal', '-shm']) if (existsSync(database + suffix)) throw new Error('Unexpected journal');
  const db = openLedgerReader(database, { immutable: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM installation').get().n, 1);
  } finally {
    db.close();
  }
  assert.equal(existsSync(database + '-wal'), false);
  assert.equal(existsSync(database + '-shm'), false);
});
