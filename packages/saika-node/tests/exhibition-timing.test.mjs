// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { testDirectory } from './support/work-dir.mjs';

test('the exhibition clock reader does not run unsafe constructs planted in a ledger schema', (t) => {
  const file = join(testDirectory(t, 'exhibition'), 'planted.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE VIEW exhibition_clock_sheet AS SELECT name AS config FROM pragma_table_list;
      CREATE TABLE exhibition_attempt_clocks(attempt TEXT, person TEXT, revision INTEGER);`);
  } finally {
    db.close();
  }
  const cli = fileURLToPath(new URL('../src/exhibition-timing.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [cli, file], { encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /unsafe use of virtual table "pragma_table_list"/);
});
