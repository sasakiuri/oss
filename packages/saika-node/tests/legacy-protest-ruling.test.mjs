// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { exportLegacyRuling } from '../src/archive.mjs';

test('a legacy exhibit identifies one historical ruling in a pinned standalone Director database', async (t) => {
  const dir = await mkdtemp(join(process.env.SAIKA_TEST_WORKDIR || process.cwd(), '.old-ruling-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'old.sqlite');
  const db = new DatabaseSync(source);
  db.exec(`
    CREATE TABLE schema_meta(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO schema_meta VALUES('version','90');
    CREATE TABLE protest_cases(id TEXT PRIMARY KEY,scope_type TEXT,scope_id TEXT,kind TEXT,parent_protest_id TEXT,subject TEXT);
    INSERT INTO protest_cases VALUES('A-2','COMPETITION','meeting','APPEAL','A-1','Correction to the minutes');
    CREATE TABLE protest_entries(id TEXT PRIMARY KEY,case_id TEXT,entry_type TEXT,statement TEXT,official_name TEXT,rule_reference TEXT,occurred_at TEXT,recorded_at TEXT);
    INSERT INTO protest_entries VALUES('entry-2','A-2','DECIDED_PARTLY_UPHELD','Attach the signed correction.','A. Clerk',NULL,'2024-01-03','2024-01-04');
    INSERT INTO protest_entries VALUES('entry-3','A-2','CLOSED','Later private correspondence','B. Clerk',NULL,'2024-01-06','2024-01-06');
  `);
  db.close();
  const hash = async (file) =>
    createHash('sha256')
      .update(await readFile(file))
      .digest('hex');
  const pin = await hash(source);
  const destination = join(dir, 'issued');
  const issue = (caseId, entryId, target, digest) => exportLegacyRuling(source, caseId, entryId, target, digest);
  const result = await issue('A-2', 'entry-2', destination, pin);
  const file = join(destination, result.file);
  assert.equal(result.sha256, await hash(file));
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    format: 'saika-director-legacy-protest-ruling-v1',
    source: { databaseDigest: 'sha256:' + pin, schemaVersion: 90, caseId: 'A-2', entryId: 'entry-2' },
    ruling: {
      scopeType: 'COMPETITION',
      scopeId: 'meeting',
      caseKind: 'APPEAL',
      parentCaseId: 'A-1',
      subject: 'Correction to the minutes',
      entryType: 'DECIDED_PARTLY_UPHELD',
      statement: 'Attach the signed correction.',
      officialName: 'A. Clerk',
      ruleReference: null,
      occurredAt: '2024-01-03',
      recordedAt: '2024-01-04',
    },
  });
  assert.deepEqual(await readdir(join(destination, 'report')), ['ruling.json']);
  await assert.rejects(issue('A-2', 'entry-2', destination, pin), { code: 'EEXIST' });
  const rejected = join(dir, 'rejected');
  await assert.rejects(issue('A-1', 'entry-2', rejected, pin), /No recorded ruling/);
  await assert.rejects(issue('A-2', 'entry-3', rejected, pin), /No recorded ruling/);
  await assert.rejects(issue('A-2', 'entry-2', rejected, 'a'.repeat(64)), /SHA-256 mismatch/);
  await assert.rejects(issue('A-2', 'entry-2', rejected), /independently recorded SHA-256/);
  await writeFile(source + '-wal', 'uncheckpointed');
  await assert.rejects(issue('A-2', 'entry-2', rejected, pin), /journal sidecars/);
  await rm(source + '-wal');
  assert.equal(await hash(source), pin);
  const changed = new DatabaseSync(source);
  changed.exec("UPDATE schema_meta SET value='109'");
  changed.close();
  await assert.rejects(issue('A-2', 'entry-2', rejected, await hash(source)), /Unsupported/);
  assert.deepEqual((await readdir(dir)).sort(), ['issued', 'old.sqlite']);
});
