// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NodeStore } from '../src/app/node-store.mjs';
import { inspectOfficeCloseout } from '../src/records/archive/archive-office-closeout.mjs';
import { createArchive, restoreArchive, verifyArchive } from '../src/records/archive/archive-snapshot.mjs';
import { BlobStore } from '../src/records/evidence/blob-store.mjs';

import { testDirectory, workDirectory } from './support/work-dir.mjs';

test('offline office recovery drill restores only the earlier original and leaves an existing destination intact', async (t) => {
  const parent = testDirectory(t, 'drill');
  const directory = join(parent, 'practice desk');
  const run = () =>
    execFileSync(process.execPath, [fileURLToPath(new URL('../src/recovery-drill.mjs', import.meta.url)), directory], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const report = JSON.parse(run());
  assert.equal(report.state, 'RECOVERY_HOLD');
  assert.deepEqual(report.recoveredOriginals, ['PAPER-001']);
  assert.deepEqual(report.outsideBackup, ['PAPER-002']);
  const archive = await verifyArchive(join(directory, 'backup'), { sha256: report.archiveSha256 });
  assert.equal(archive.metadata.verifiedBlobs, 1);
  const receipt = JSON.parse(await readFile(join(directory, 'restored', 'recovery', 'restore.json'), 'utf8'));
  assert.equal(receipt.archiveSha256, report.archiveSha256);
  await writeFile(join(directory, 'existing.txt'), 'already in use');
  assert.throws(run);
  assert.equal(await readFile(join(directory, 'existing.txt'), 'utf8'), 'already in use');
  assert.deepEqual(await verifyArchive(join(directory, 'backup'), { sha256: report.archiveSha256 }), archive);
});

async function fixture(t) {
  const root = workDirectory('archive');
  const source = join(root, 'node.sqlite3');
  const workspace = randomUUID(),
    meet = randomUUID(),
    owner = randomUUID();
  const store = new NodeStore({
    database: source,
    mode: 'ACTIVE',
    workspaceId: workspace,
    meetId: meet,
    blobQuotaBytes: 1024,
  });
  const { db, blobs } = store;
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  db.exec('PRAGMA wal_autocheckpoint=0');
  const bytes = Buffer.from('original evidence');
  const upload = {
    uploadId: randomUUID(),
    expectedSize: String(bytes.length),
    expectedDigest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    scope: { meetId: meet, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] },
    mediaType: 'text/plain',
  };
  blobs.begin(workspace, owner, upload, new Date(Date.now() + 3600000).toISOString());
  blobs.put(workspace, owner, upload.uploadId, 0, bytes.length, bytes);
  blobs.complete(workspace, owner, upload);
  return {
    root,
    source,
    db,
    workspace,
    meet,
    owner,
    upload,
    bytes,
    archive: join(root, 'backup'),
    restore: join(root, 'standby'),
  };
}

test('captures committed WAL, omits uncommitted records, verifies without writing and restores in recovery hold', async (t) => {
  const f = await fixture(t);
  f.db.exec(
    "INSERT INTO commands VALUES ('committed','clerk','digest','saved'); BEGIN IMMEDIATE; INSERT INTO commands VALUES ('pending','clerk','digest','uncommitted')",
  );
  const manifest = await createArchive(f.source, f.archive);
  f.db.exec('ROLLBACK');
  assert.equal(manifest.state, 'COMPLETE');
  assert.equal(manifest.metadata.verifiedBlobs, 1);
  assert.equal(manifest.metadata.meetId, f.meet);
  const snapshot = join(f.archive, 'snapshot');
  const contents = await readdir(snapshot);
  assert.deepEqual(contents.sort(), ['ledger.sqlite3', 'manifest.json']);
  if (process.platform !== 'win32') {
    assert.equal((await stat(f.archive)).mode & 0o077, 0);
    assert.equal((await stat(join(snapshot, 'ledger.sqlite3'))).mode & 0o077, 0);
    await chmod(snapshot, 0o500);
  }
  try {
    assert.deepEqual(await verifyArchive(f.archive), manifest);
    const restored = await restoreArchive(f.archive, f.restore);
    assert.equal(restored.state, 'RECOVERY_HOLD');
    assert.equal(restored.archiveSha256, manifest.file.sha256);
  } finally {
    if (process.platform !== 'win32') await chmod(snapshot, 0o700);
  }
  assert.deepEqual(await readdir(snapshot), contents);
  assert.equal(f.db.prepare("SELECT name FROM sqlite_schema WHERE name='saika_recovery_hold'").get(), undefined);

  const db = new DatabaseSync(join(f.restore, 'recovery', 'ledger.sqlite3'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM commands').get().n, 1);
    assert.equal(db.prepare('SELECT id FROM commands').get().id, 'committed');
    assert.equal(
      db.prepare('SELECT archive_sha256 FROM saika_recovery_hold').get().archive_sha256,
      manifest.file.sha256,
    );
    const blob = new BlobStore(db, { readOnly: true }).content(f.workspace, f.owner, f.upload.expectedDigest);
    assert.deepEqual(Buffer.concat([...blob.chunks]), f.bytes);
  } finally {
    db.close();
  }
});

test('a caller-pinned archive digest detects a rollback to an otherwise valid snapshot before restore', async (t) => {
  const f = await fixture(t);
  const earlier = await createArchive(f.source, f.archive);
  f.db.prepare('INSERT INTO commands VALUES (?,?,?,?)').run('later', 'clerk', 'digest', 'saved');
  const latest = join(f.root, 'latest');
  const current = await createArchive(f.source, latest);
  assert.notEqual(earlier.file.sha256, current.file.sha256);
  assert.deepEqual(await verifyArchive(f.archive), earlier);
  const cli = fileURLToPath(new URL('../src/archive.mjs', import.meta.url));
  const run = (...args) =>
    JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', stdio: 'pipe' }));
  assert.deepEqual(run('verify', latest, '--sha256', current.file.sha256), current);
  const protocol = run('protocol-info');
  assert.deepEqual(
    run('verify', latest, '--sha256', current.file.sha256, '--protocol-sha256', protocol.sha256),
    current,
  );
  assert.throws(
    () => run('restore', latest, f.restore, '--sha256', current.file.sha256, '--protocol-sha256', '0'.repeat(64)),
    /installed office protocol differs/,
  );
  await assert.rejects(stat(f.restore), { code: 'ENOENT' });
  assert.throws(() => run('verify', latest, '--sha256', ''), /Invalid expected archive digest/);
  await assert.rejects(verifyArchive(f.archive, { sha256: current.file.sha256 }), /expected archive digest/i);
  await assert.rejects(
    restoreArchive(f.archive, f.restore, { sha256: current.file.sha256 }),
    /expected archive digest/i,
  );
  await assert.rejects(stat(f.restore), { code: 'ENOENT' });
  const receipt = run('restore', latest, f.restore, '--sha256', current.file.sha256);
  assert.equal(receipt.state, 'RECOVERY_HOLD');
  assert.equal(receipt.archiveSha256, current.file.sha256);
});

test('a records handover binds the collected copies to verified originals in this archive', async (t) => {
  const f = await fixture(t);
  const snapshot = await createArchive(f.source, f.archive);
  const copy = join(f.root, 'recovered-paper.bin');
  await writeFile(copy, f.bytes);
  const check = (...files) => inspectOfficeCloseout(f.archive, snapshot.file.sha256, { originals: files });
  assert.deepEqual((await check(copy, copy)).collectedOriginals, {
    distinctContents: 1,
    listSha256: createHash('sha256').update(f.upload.expectedDigest).digest('hex'),
  });
  assert.equal((await check()).collectedOriginals, undefined);
  await writeFile(copy, Buffer.from('modified evidence'));
  await assert.rejects(check(copy), /collected original is missing/i);
});

test('a meet closeout compares the independently pinned field register with the filed run, claim and return originals', async (t) => {
  const f = await fixture(t);
  const blobs = new BlobStore(f.db);
  function file(value) {
    const bytes = Buffer.from(JSON.stringify(value));
    const upload = {
      ...f.upload,
      uploadId: randomUUID(),
      expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      expectedSize: String(bytes.length),
    };
    blobs.begin(f.workspace, f.owner, upload, new Date(Date.now() + 60000).toISOString());
    blobs.put(f.workspace, f.owner, upload.uploadId, 0, bytes.length, bytes);
    blobs.complete(f.workspace, f.owner, upload);
    return upload.expectedDigest;
  }
  const runId = randomUUID(),
    claimId = randomUUID(),
    evidenceId = randomUUID(),
    cellId = randomUUID();
  const run = file({
    runId,
    cellId,
    lifecycleEpoch: '1',
    controlRevision: '2',
    planId: randomUUID(),
    ruleManifestId: randomUUID(),
    state: 'ENDED',
    currentStepId: randomUUID(),
    blockingConditionIds: [],
  });
  const claim = file({
    claimId,
    resourceId: randomUUID(),
    ownerCellId: cellId,
    ownerNodeId: randomUUID(),
    claimEpoch: '1',
    revision: '2',
    state: 'RELEASED',
    applicationEvidenceIds: [evidenceId],
  });
  const index = {
    format: 'saika-field-closeout-v1',
    workspaceId: f.workspace,
    meetId: f.meet,
    runs: { [runId]: run },
    claims: { [claimId]: claim },
    evidence: { [evidenceId]: f.upload.expectedDigest },
  };
  const pin = file(index);
  const misidentified = file({ ...index, runs: { [randomUUID()]: run } });
  const missing = file({ ...index, evidence: {} });
  const snapshot = await createArchive(f.source, f.archive);
  const check = (digest) => inspectOfficeCloseout(f.archive, snapshot.file.sha256, { fieldRegisterDigest: digest });
  const { fieldResources } = await check(pin);
  assert.equal(fieldResources.registerDigest, pin);
  assert.equal(fieldResources.runs[0].state, 'ENDED');
  assert.equal(fieldResources.claims[0].state, 'RELEASED');
  assert.deepEqual(fieldResources.claims[0].unfiledEvidenceIds, []);
  assert.deepEqual((await check(missing)).fieldResources.claims[0].unfiledEvidenceIds, [evidenceId]);
  await assert.rejects(check(misidentified), /identifier differs/);
  assert.equal((await check(undefined)).fieldResources, 'SEPARATE_FIELD_RECORD_REQUIRED');
});

test('publication verification only reports findings from the currently inspected ledger', async (t) => {
  const f = await fixture(t);
  const manifest = await createArchive(f.source, f.archive);
  const id = randomUUID();
  await writeFile(
    join(f.archive, 'snapshot', 'manifest.json'),
    JSON.stringify({ ...manifest, verifiedPublication: { publicationId: id } }),
  );
  assert.deepEqual(await verifyArchive(f.archive, { sha256: manifest.file.sha256 }), manifest);
  await assert.rejects(
    verifyArchive(f.archive, { sha256: manifest.file.sha256, publicationId: id }),
    /no issued results/,
  );
});

test('an administrator compares the current archive and ledger filesystems without qualifying independent storage', async (t) => {
  const f = await fixture(t);
  const manifest = await createArchive(f.source, f.archive);
  const cli = fileURLToPath(new URL('../src/archive.mjs', import.meta.url));
  const compare = (file) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [cli, 'verify', f.archive, '--sha256', manifest.file.sha256, '--compare-storage-with', file],
        { stdio: 'pipe', encoding: 'utf8' },
      ),
    );
  const report = compare(f.source);
  assert.deepEqual(report.storageComparison, { filesystem: 'SAME', independentStorageConfirmed: false });
  assert.equal(report.file.sha256, manifest.file.sha256);
  const retained = join(f.root, 'retained-archive');
  const retainedManifest = await createArchive(f.source, retained);
  assert.deepEqual(compare(join(retained, 'snapshot', 'ledger.sqlite3')), report);
  assert.deepEqual(await verifyArchive(retained, { sha256: retainedManifest.file.sha256 }), retainedManifest);
  const other = await fixture(t);
  assert.throws(() => compare(other.source), /different workspace or meet/i);
  const unseen = join(f.root, 'missing-source.sqlite3');
  assert.throws(() => compare(unseen));
  await assert.rejects(stat(unseen), { code: 'ENOENT' });
  // A report copied into a manifest cannot supply a current location observation.
  const manifestFile = join(f.archive, 'snapshot', 'manifest.json');
  await writeFile(
    manifestFile,
    JSON.stringify({ ...manifest, storageComparison: { filesystem: 'DIFFERENT', independentStorageConfirmed: true } }),
  );
  assert.deepEqual(await verifyArchive(f.archive), manifest);
  assert.deepEqual(compare(f.source), report);
  assert.deepEqual(
    Buffer.concat([
      ...new BlobStore(f.db, { readOnly: true }).content(f.workspace, f.owner, f.upload.expectedDigest).chunks,
    ]),
    f.bytes,
  );
});

test('rejects old or partial destinations and publishes only one archive for concurrent requests', async (t) => {
  const f = await fixture(t);
  const simultaneous = await Promise.allSettled([
    createArchive(f.source, f.archive),
    createArchive(f.source, f.archive),
  ]);
  assert.deepEqual(simultaneous.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  const snapshot = await verifyArchive(f.archive);
  await mkdir(f.restore);
  await writeFile(join(f.restore, 'existing'), 'keep');
  await assert.rejects(restoreArchive(f.archive, f.restore), { code: 'EEXIST' });
  assert.equal(await readFile(join(f.restore, 'existing'), 'utf8'), 'keep');
  await assert.rejects(restoreArchive(f.archive, join(f.archive, 'nested')), /outside the archive/);
  assert.deepEqual(await verifyArchive(f.archive), snapshot);
  const partial = join(f.root, 'partial');
  await mkdir(join(partial, 'snapshot'), { recursive: true });
  await assert.rejects(verifyArchive(partial), /Incomplete/);
  await assert.rejects(restoreArchive(partial, join(f.root, 'never-created')));
  await assert.rejects(stat(join(f.root, 'never-created')), { code: 'ENOENT' });
  assert.equal(
    (await readdir(f.root)).some((n) => n.startsWith('.saika-archive-')),
    false,
  );
});

test('rejects altered bytes, mismatched manifest and corruption of an already verified original', async (t) => {
  const f = await fixture(t);
  const manifest = await createArchive(f.source, f.archive);
  const meta = join(f.archive, 'snapshot', 'manifest.json');
  await writeFile(meta, JSON.stringify({ ...manifest, metadata: { ...manifest.metadata, workspaceId: randomUUID() } }));
  await assert.rejects(verifyArchive(f.archive), /metadata mismatch/);
  await writeFile(meta, JSON.stringify(manifest));
  await writeFile(join(f.archive, 'snapshot', 'ledger.sqlite3'), Buffer.from('tampered'));
  await assert.rejects(verifyArchive(f.archive), /checksum mismatch/);
  f.db.prepare('UPDATE blob_chunks SET bytes=?').run(Buffer.from('different'));
  const other = join(f.root, 'new-backup');
  await assert.rejects(createArchive(f.source, other), /Verified blob content differs/);
  await assert.rejects(stat(other), { code: 'ENOENT' });
});

test('rejects broken foreign keys while retaining the source for recovery', async (t) => {
  const f = await fixture(t);
  f.db.exec("PRAGMA foreign_keys=OFF; UPDATE blob_chunks SET upload_id='missing'");
  await assert.rejects(createArchive(f.source, f.archive), /foreign key check failed/);
  await assert.rejects(stat(f.archive), { code: 'ENOENT' });
  assert.equal(f.db.prepare('SELECT upload_id FROM blob_chunks').get().upload_id, 'missing');
});

test('rejects a ledger with matching table names but a foreign format or newer schema version', async (t) => {
  const f = await fixture(t);
  const applicationId = f.db.prepare('PRAGMA application_id').get().application_id;
  for (const change of ['PRAGMA application_id=0', `PRAGMA application_id=${applicationId}; PRAGMA user_version=99`]) {
    f.db.exec(change);
    await assert.rejects(createArchive(f.source, f.archive), /ledger format or version/);
    await assert.rejects(stat(f.archive), { code: 'ENOENT' });
  }
});

test(
  'Windows archives and restored originals expose an owner-only DACL for the directory and each private file',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const f = await fixture(t);
    await createArchive(f.source, f.archive);
    await restoreArchive(f.archive, f.restore);
    const paths = [
      f.archive,
      join(f.archive, 'snapshot'),
      join(f.archive, 'snapshot', 'ledger.sqlite3'),
      join(f.archive, 'snapshot', 'manifest.json'),
      f.restore,
      join(f.restore, 'recovery'),
      join(f.restore, 'recovery', 'ledger.sqlite3'),
      join(f.restore, 'recovery', 'restore.json'),
    ];
    const check = `
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    foreach ($path in (ConvertFrom-Json $env:SAIKA_ARCHIVE_TEST_PATHS)) {
      $acl = Get-Acl -LiteralPath $path
      $rules = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
      if ($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid -or
          $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl) {
        throw ('Additional access to ' + $path)
      }
    }`;
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(check, 'utf16le').toString('base64')],
      {
        windowsHide: true,
        env: { ...process.env, SAIKA_ARCHIVE_TEST_PATHS: JSON.stringify(paths) },
      },
    );
  },
);
