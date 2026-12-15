// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NodeStore } from '../src/node-store.mjs';
import { checkWriterBuild } from '../src/sqlite-build-check.mjs';

test('qualifies only the persisted writer build with matching source, compile options, trusted manifest and verified fix evidence', (t) => {
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'build-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, 'venue.sqlite'),
    config = { workspaceId: randomUUID(), meetId: randomUUID(), mode: 'ACTIVE', database };
  const store = new NodeStore(config);
  const source = store.db.prepare('SELECT sqlite_source_id() AS id').get().id;
  const options = store.db
    .prepare('PRAGMA compile_options')
    .all()
    .map((row) => row.compile_options)
    .sort();
  store.close();
  const measured = checkWriterBuild(database);
  assert.equal(measured.status, 'MEASURED');
  assert.equal(measured.runtime.sqliteSourceId, source);
  assert.match(measured.runtime.images.executable, /^[a-f0-9]{64}$/);
  assert.ok(options.length);
  assert.deepEqual(measured.runtime.compileOptions, options);
  new NodeStore(config).close();
  assert.deepEqual(checkWriterBuild(database), measured);
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const evidence = 'Synthetic test record of a build review',
    evidFile = join(dir, 'fix.txt'),
    manifest = join(dir, 'approved.json');
  writeFileSync(evidFile, evidence);
  const entry = {
    runtime: { ...measured.runtime, compileOptions: options.toReversed() },
    approvedBy: 'Synthetic review',
    fixEvidence: { file: 'fix.txt', sha256: hash(evidence) },
  };
  function save(...builds) {
    const bytes = JSON.stringify({ format: 'saika-sqlite-builds-v1', builds });
    writeFileSync(manifest, bytes);
    return hash(bytes);
  }
  const verified = checkWriterBuild(database, manifest, save(entry));
  assert.equal(verified.status, 'APPROVAL_MATCHED');
  assert.deepEqual(verified.fixEvidence, entry.fixEvidence);
  for (const different of [
    { sqliteSourceId: source + '-backport' },
    { compileOptions: options.slice(1) },
    { arch: 'other' },
    { images: { ...measured.runtime.images, executable: hash('different binary') } },
  ]) {
    const other = { ...entry, runtime: { ...entry.runtime, ...different } };
    assert.throws(() => checkWriterBuild(database, manifest, save(other)), /approved build/);
  }
  assert.throws(() => checkWriterBuild(database, manifest, save(entry, entry)), /unambiguous/);
  const trusted = save(entry);
  assert.throws(() => checkWriterBuild(database, manifest, hash('changed')), /checksum/);
  writeFileSync(evidFile, 'Changed test report');
  assert.throws(() => checkWriterBuild(database, manifest, trusted), /checksum/);
  const old = new DatabaseSync(database);
  old.exec('DROP TABLE saika_writer_builds');
  old.close();
  new NodeStore({ ...config, mode: 'RECOVERY' }).close();
  assert.throws(() => checkWriterBuild(database), /No SQLite build was recorded/);
  new NodeStore(config).close();
  assert.deepEqual(checkWriterBuild(database).runtime, measured.runtime);
});
