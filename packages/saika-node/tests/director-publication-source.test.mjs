// SPDX-License-Identifier: MIT
// @ts-check
// Node reads a registered Director database directly. Every query it runs there must prepare against the schema
// Director's migrations produce, as pinned in Director's own migration test (turbo.json lists the snapshot as an
// input of this package's tests).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { directorQueries } from '../src/records/results/director-publication-source.mjs';

const snapshot = new URL(
  '../../saika-director/tests/unit/main/infrastructure/database/migrated-schema.txt',
  import.meta.url,
);

test("every Director query of the publication source prepares against Director's migrated schema", (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // The snapshot lists Director's schema objects ordered by type and name; create the tables before the rest.
  // SQLite creates its own sqlite_sequence table for AUTOINCREMENT.
  const statements = readFileSync(snapshot, 'utf8')
    .trimEnd()
    .split(/;\n\n/)
    .filter((sql) => !sql.startsWith('CREATE TABLE sqlite_sequence'));
  const kind = (/** @type {string} */ sql) => (/^CREATE TABLE/.test(sql) ? 0 : /^CREATE VIEW/.test(sql) ? 1 : 2);
  for (const sql of statements.toSorted((a, b) => kind(a) - kind(b))) db.exec(sql.replace(/;$/, '') + ';');
  assert.deepEqual(Object.keys(directorQueries).sort(), [
    'attemptRegister',
    'bookEdition',
    'certifiedContent',
    'championship',
    'edition',
    'scopeLinks',
  ]);
  for (const [name, sql] of Object.entries(directorQueries)) assert.doesNotThrow(() => db.prepare(sql), name);
});
