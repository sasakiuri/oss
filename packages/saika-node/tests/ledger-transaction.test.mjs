// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { hasTable, readSnapshot, writeTransaction } from '../src/ledger/ledger-transaction.mjs';
import { ApiError } from '../src/wire.mjs';

function ledger(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE notes(text TEXT NOT NULL) STRICT; CREATE VIEW note_view AS SELECT text FROM notes');
  return db;
}
const texts = (db) =>
  db
    .prepare('SELECT text FROM notes ORDER BY rowid')
    .all()
    .map((row) => row.text);
const insert = (db, text) => db.prepare('INSERT INTO notes VALUES(?)').run(text);

test('a write transaction commits, rolls back a failure and keeps a rejection marked commitState', (t) => {
  const db = ledger(t);
  assert.equal(
    writeTransaction(db, () => (insert(db, 'kept'), 'value')),
    'value',
  );
  assert.throws(() => writeTransaction(db, () => (insert(db, 'discarded'), assert.fail('stop'))), /stop/);
  const rejection = new ApiError(409, 'RECORDED_CONFLICT', undefined, { commitState: true });
  assert.throws(
    () =>
      writeTransaction(db, () => {
        insert(db, 'recorded');
        throw rejection;
      }),
    rejection,
  );
  assert.equal(db.isTransaction, false);
  assert.deepEqual(texts(db), ['kept', 'recorded']);
  assert.equal(new ApiError(409, 'PLAIN').commitState, undefined);
});

test('nested transactions join the open one, which decides the outcome', (t) => {
  const db = ledger(t);
  db.exec('BEGIN IMMEDIATE');
  assert.throws(() => writeTransaction(db, () => (insert(db, 'inner'), assert.fail('inner failure'))));
  assert.equal(db.isTransaction, true, 'a joined failure leaves the outer transaction open');
  readSnapshot(db, () => insert(db, 'second'));
  db.exec('ROLLBACK');
  assert.deepEqual(texts(db), []);
});

test('a read snapshot runs in a deferred transaction and ends it', (t) => {
  const db = ledger(t);
  insert(db, 'first');
  assert.deepEqual(
    readSnapshot(db, () => {
      assert.equal(db.isTransaction, true);
      return texts(db);
    }),
    ['first'],
  );
  assert.throws(() => readSnapshot(db, () => assert.fail('read failure')));
  assert.equal(db.isTransaction, false);
});

test('only tables count as present', (t) => {
  const db = ledger(t);
  assert.equal(hasTable(db, 'notes'), true);
  assert.equal(hasTable(db, 'note_view'), false);
  assert.equal(hasTable(db, 'missing'), false);
});
