// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Characterizes the custody commands of `archive.mjs` as an operator runs them: protect, protection-status and
// export-legacy-ruling. A successful `protect` needs a source and an archive root on separate mounted
// filesystems, which a test directory cannot provide; its failure output and the status of retained receipts
// are pinned instead.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { NodeStore } from '../src/app/node-store.mjs';

import { runArchive } from './support/archive-cli.mjs';
import { testDirectory } from './support/work-dir.mjs';

const keys = (/** @type {object} */ value) => Object.keys(value).sort();
const writeJson = (/** @type {string} */ file, /** @type {object} */ value) =>
  writeFileSync(file, JSON.stringify(value));
const hashFile = (/** @type {string} */ file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** A ledger, an archive root and a custodian's media record for them, all on the test directory's filesystem. */
function custody(t) {
  /** @type {NodeStore | undefined} */
  let store;
  t.after(() => store?.close());
  const dir = testDirectory(t, 'protection-cli');
  const config = {
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    mode: 'ACTIVE',
    database: join(dir, 'ledger.db'),
    blobQuotaBytes: 1024,
  };
  store = new NodeStore(config);
  const archiveRoot = join(dir, 'backup');
  const receipts = join(dir, 'receipts');
  mkdirSync(archiveRoot);
  mkdirSync(receipts);
  const evidence = join(dir, 'media.json');
  writeJson(evidence, {
    sourcePath: config.database,
    archiveRoot,
    sourceMedium: 'Office laptop internal disk',
    archiveMedium: 'Custodian USB disk 2',
    verifiedBy: 'Records custodian',
    basis: 'Separate enclosures checked at the venue',
  });
  return { dir, config, archiveRoot, receipts, evidence };
}

/** Writes a completed protection receipt for the series of `world`, as `protect` publishes it. */
function retainReceipt(world, snapshotStartedMs, confirmedMs = snapshotStartedMs + 20) {
  const id = snapshotStartedMs + '-' + randomUUID();
  const { workspaceId, meetId, database: sourcePath } = world.config;
  const series = { workspaceId, meetId, sourcePath, archiveRoot: world.archiveRoot };
  mkdirSync(join(world.receipts, 'series', 'evidence'), { recursive: true });
  writeJson(join(world.receipts, 'series', 'evidence', 'identity.json'), series);
  const receipt = {
    format: 'saika-office-protection-v1',
    id,
    archiveRoot: world.archiveRoot,
    snapshotStartedMs,
    archiveSha256: 'a'.repeat(64),
    workspaceId,
    meetId,
    coverage: { cases: { count: 0, firstReceipt: null, lastReceipt: null }, streams: [] },
    media: { sourcePath },
    confirmedMs,
  };
  mkdirSync(join(world.receipts, id, 'evidence'), { recursive: true });
  writeJson(join(world.receipts, id, 'evidence', 'receipt.json'), receipt);
  return receipt;
}

const protect = (world, ...extra) =>
  runArchive(
    'protect',
    world.config.database,
    world.archiveRoot,
    '--storage-evidence',
    world.evidence,
    '--archive-receipt',
    world.receipts,
    ...extra,
  );
const status = (world, archiveRoot = world.archiveRoot) =>
  runArchive('protection-status', archiveRoot, '--archive-receipt', world.receipts);

test('protect prints BACKUP_FAILED with the last confirmed status and exits 1', async (t) => {
  const world = custody(t);
  const failed = await protect(world);
  assert.equal(failed.status, 1);
  // The failure is printed on stdout and its cause on stderr.
  assert.deepEqual(failed.output, {
    state: 'BACKUP_FAILED',
    protection: { state: 'NO_VERIFIED_ARCHIVE', targetMs: 300000, recoveryPointAgeMs: null, lastVerified: null },
  });
  assert.equal(failed.stderr, 'The local source and archive must be on distinguishable mounted filesystems.');
  assert.deepEqual(readdirSync(world.archiveRoot), []);
  assert.deepEqual(readdirSync(world.receipts), []);

  // A retained receipt is reported as the last confirmed coverage.
  const receipt = retainReceipt(world, Date.now() - 10_000);
  const retained = await protect(world);
  assert.equal(retained.status, 1);
  assert.deepEqual(keys(retained.output), ['protection', 'state']);
  assert.equal(retained.output.state, 'BACKUP_FAILED');
  assert.deepEqual(keys(retained.output.protection), [
    'lastVerified',
    'measuredAt',
    'recoveryPointAgeMs',
    'state',
    'targetMs',
  ]);
  assert.equal(retained.output.protection.state, 'WITHIN_TARGET');
  assert.deepEqual(retained.output.protection.lastVerified, receipt);

  // Media documented as the same medium is refused before the filesystems are compared.
  writeJson(world.evidence, {
    ...JSON.parse(readFileSync(world.evidence, 'utf8')),
    archiveMedium: 'Office laptop internal disk',
  });
  const undocumented = await protect(world);
  assert.equal(undocumented.status, 1);
  assert.equal(undocumented.output.state, 'BACKUP_FAILED');
  assert.equal(undocumented.stderr, 'Separate source and archive media must be documented for these paths.');
});

test('protect reports RECEIPT_UNAVAILABLE without targetMs when the receipt directory cannot be read', async (t) => {
  const world = custody(t);
  const failed = await protect({ ...world, receipts: join(world.dir, 'missing') });
  assert.equal(failed.status, 1);
  assert.deepEqual(failed.output, {
    state: 'BACKUP_FAILED',
    protection: { state: 'RECEIPT_UNAVAILABLE', recoveryPointAgeMs: null, lastVerified: null },
  });
  assert.equal(failed.stderr, 'The local source and archive must be on distinguishable mounted filesystems.');
});

test('protect and protection-status need their own options', async (t) => {
  const world = custody(t);
  // Without --storage-evidence the line selects no command.
  const incomplete = await runArchive(
    'protect',
    world.config.database,
    world.archiveRoot,
    '--archive-receipt',
    world.receipts,
  );
  assert.equal(incomplete.status, 1);
  assert.equal(incomplete.stdout, '');
  assert.match(incomplete.stderr, /^Usage: archive\.mjs /);
  const misplaced = await runArchive(
    'protection-status',
    world.archiveRoot,
    '--archive-receipt',
    world.receipts,
    '--storage-evidence',
    world.evidence,
  );
  assert.equal(misplaced.status, 1);
  assert.equal(misplaced.stderr, '--storage-evidence requires protect');
  const foreign = await runArchive('verify', world.archiveRoot, '--archive-receipt', world.receipts);
  assert.equal(foreign.status, 1);
  assert.equal(foreign.stderr, '--archive-receipt requires protect or protection-status');
});

test('protection-status reports the retained receipts and exits 0 whatever the state', async (t) => {
  const world = custody(t);
  const empty = await status(world);
  assert.equal(empty.status, 0, empty.stderr);
  // No measuredAt for an empty receipt directory.
  assert.deepEqual(empty.output, {
    state: 'NO_VERIFIED_ARCHIVE',
    targetMs: 300000,
    recoveryPointAgeMs: null,
    lastVerified: null,
  });

  const receipt = retainReceipt(world, Date.now() - 10_000);
  const within = await status(world);
  assert.equal(within.status, 0, within.stderr);
  assert.deepEqual(keys(within.output), ['lastVerified', 'measuredAt', 'recoveryPointAgeMs', 'state', 'targetMs']);
  assert.equal(within.output.state, 'WITHIN_TARGET');
  assert.equal(within.output.targetMs, 300000);
  assert.ok(within.output.recoveryPointAgeMs >= 10_000 && within.output.recoveryPointAgeMs < 300_000);
  assert.ok(Number.isFinite(Date.parse(within.output.measuredAt)));
  assert.deepEqual(within.output.lastVerified, receipt);

  // An overdue recovery point is a status, not a failure of the command. Only the newest receipt is read, so
  // each state gets its own receipt directory.
  const overdueWorld = { ...world, receipts: join(world.dir, 'overdue') };
  mkdirSync(overdueWorld.receipts);
  retainReceipt(overdueWorld, Date.now() - 400_000);
  const overdue = await status(overdueWorld);
  assert.equal(overdue.status, 0, overdue.stderr);
  assert.equal(overdue.output.state, 'RECOVERY_POINT_OVERDUE');
  assert.ok(overdue.output.recoveryPointAgeMs > 300_000);

  // A confirmation later than the current clock leaves the age unknown.
  const futureWorld = { ...world, receipts: join(world.dir, 'future') };
  mkdirSync(futureWorld.receipts);
  retainReceipt(futureWorld, Date.now() - 1000, Date.now() + 3_600_000);
  const uncertain = await status(futureWorld);
  assert.equal(uncertain.status, 0, uncertain.stderr);
  assert.equal(uncertain.output.state, 'CLOCK_UNCERTAIN');
  assert.equal(uncertain.output.recoveryPointAgeMs, null);

  const otherRoot = await status(world, join(world.dir, 'other-root'));
  assert.equal(otherRoot.status, 1);
  assert.equal(otherRoot.stdout, '');
  assert.equal(otherRoot.stderr, 'The retained protection receipt does not identify this backup series.');

  const missing = await status({ ...world, receipts: join(world.dir, 'missing') });
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /^ENOENT: no such file or directory, scandir /);
});

test('export-legacy-ruling writes one report from a pinned standalone database', async (t) => {
  const dir = testDirectory(t, 'legacy-cli');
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
  const pin = hashFile(source);
  const exportTo = (name, entryId = 'entry-2', ...extra) =>
    runArchive('export-legacy-ruling', source, 'A-2', entryId, join(dir, name), ...extra);

  const issued = await exportTo('issued', 'entry-2', '--sha256', pin);
  assert.equal(issued.status, 0, issued.stderr);
  // No archive identity: the source is the legacy database.
  assert.deepEqual(keys(issued.output), ['bytes', 'file', 'sha256', 'source']);
  assert.deepEqual(issued.output.source, {
    databaseDigest: 'sha256:' + pin,
    schemaVersion: 90,
    caseId: 'A-2',
    entryId: 'entry-2',
  });
  assert.equal(issued.output.file, 'report/ruling.json');
  const report = join(dir, 'issued', issued.output.file);
  assert.equal(issued.output.sha256, hashFile(report));
  assert.equal(issued.output.bytes, readFileSync(report).length);
  assert.equal(JSON.parse(readFileSync(report, 'utf8')).format, 'saika-director-legacy-protest-ruling-v1');

  for (const { name, entryId, extra, message } of [
    {
      name: 'unpinned',
      entryId: 'entry-2',
      extra: [],
      message: 'Supply the independently recorded SHA-256 of the closed legacy database.',
    },
    {
      name: 'mismatch',
      entryId: 'entry-2',
      extra: ['--sha256', 'a'.repeat(64)],
      message: 'Legacy database SHA-256 mismatch.',
    },
    {
      name: 'closed',
      entryId: 'entry-3',
      extra: ['--sha256', pin],
      message: 'No recorded ruling matches the supplied legacy case and entry.',
    },
  ]) {
    const refused = await exportTo(name, entryId, ...extra);
    assert.equal(refused.status, 1, name);
    assert.equal(refused.stdout, '', name);
    assert.equal(refused.stderr, message, name);
    assert.equal(existsSync(join(dir, name)), false, name);
  }
});
