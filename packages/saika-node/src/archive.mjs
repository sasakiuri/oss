// SPDX-License-Identifier: MIT
import { execFile } from 'node:child_process';
import { createHash, createPublicKey, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs, promisify } from 'node:util';

import { readClerkAttribution } from '@sasakiuri/saika-protocol/v3/clerk-attribution';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readAssessmentPapers } from './archive-assessment-papers.mjs';
import { compareArchivedCases, readArchivedCase } from './archive-case-history.mjs';
import { readEligibilityReviews } from './archive-eligibility-reviews.mjs';
import { readFiledCollection } from './archive-collection.mjs';
import { readArchivedIntervalAccounting } from './archive-interval-accounting.mjs';
import { archivedOfficeInventory } from './archive-office-closeout.mjs';
import { archivedCoverage, readProtectionStatus, verifyBackupMedia } from './archive-protection.mjs';
import { readPublicRuling } from './archive-public-ruling.mjs';
import { comparePublicationRules, replayArchivedPublication } from './archive-publication.mjs';
import { assessArchivedObservation } from './archive-observation-assessment.mjs';
import { readFiledReadingComparison } from './archive-reading-comparison.mjs';
import { inspectResultCopy, inspectVenueReturn } from './archive-result-copy.mjs';
import { checkArchivedSelection, draftArchivedSelection } from './archive-selection.mjs';
import { readArchivedOrigin } from './archive-venue-origin.mjs';
import { readArchivedSelectionWithdrawal } from './filed-selection-withdrawal.mjs';
import { checkLedgerFile, inspectLedger, verifyLedgerIntegrity } from './ledger-format.mjs';
import { localLedgerPath } from './ledger-location.mjs';
import { readLegacyProtestRuling } from './legacy-protest-ruling.mjs';
import { meetCaseDispositions } from './meet-case-dispositions.mjs';
import { readLocalRecord } from './office-client.mjs';
import { officeProtocol, requireOfficeProtocol } from './office-protocol.mjs';
import { readArchivedRosterRegister } from './office-roster-ruling.mjs';
import { measureOriginal } from './office-upload.mjs';
import { sqliteRuntime } from './sqlite-runtime.mjs';
import { validateRecord } from './wire.mjs';

const databaseName = 'ledger.sqlite3';
const manifestName = 'manifest.json';

async function digestFile(file) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

function recordStatus(stored, independent) {
  if (stored === undefined) return 'MISSING';
  return isDeepStrictEqual(stored, independent) ? 'MATCH' : 'DIFFERENT';
}

function compareDecisions(db, workspaceId, decisions) {
  if (!decisions.length) return [];
  const hasDecisions = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='procedure_records'").get();
  const lookup =
    hasDecisions &&
    db.prepare(
      `SELECT record FROM procedure_records WHERE workspace=? AND kind='decisions' AND id=? AND case_id=?
       AND json_extract(record,'$.decisionRevision')=? ORDER BY version DESC LIMIT 1`,
    );
  return decisions.map((decision) => {
    validateRecord('DecisionRecord', decision);
    const {
      decisionId,
      decisionRevision,
      proposal: { caseId },
    } = decision;
    const row = lookup?.get(workspaceId, decisionId, caseId, decisionRevision);
    return { caseId, decisionId, decisionRevision, status: recordStatus(row && JSON.parse(row.record), decision) };
  });
}

function compareNotices(db, workspaceId, notices) {
  const hasRecords = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='procedure_records'").get();
  const lookup =
    hasRecords &&
    db.prepare(
      "SELECT record FROM procedure_records WHERE workspace=? AND kind='notices' AND case_id=? AND id=? AND version=1",
    );
  return notices.map((notice) => {
    validateRecord('NoticeRecord', notice);
    const { caseId, decisionId, noticeId } = notice;
    if (!caseId || !decisionId) throw new Error('Expected a notice for an issued case decision');
    const row = lookup?.get(workspaceId, caseId, noticeId);
    return { caseId, decisionId, noticeId, status: recordStatus(row && JSON.parse(row.record), notice) };
  });
}

function compareReceipts(db, workspaceId, receipts) {
  if (!receipts.length) return [];
  const lookup = db.prepare('SELECT record FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?');
  return receipts.map((receipt) => {
    const expected = validateRecord('ProcedureCase', readClerkAttribution(receipt, 'enteredBy'));
    if (expected.caseRevision !== '1') throw new Error('Expected the original receipt at revision 1');
    const row = lookup.get(workspaceId, expected.scope.meetId, expected.caseId);
    const stored = row && readClerkAttribution(JSON.parse(row.record), 'enteredBy');
    return { caseId: expected.caseId, receiptNumber: expected.receiptNumber, status: recordStatus(stored, expected) };
  });
}

function checkHeldUploads(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='evidence_holds'").get()) return;
  // The recorded hold names the evidence. The expiry worker uses the indexed membership.
  const difference = db
    .prepare(
      `
    WITH declared(workspace,hold_id,upload_id) AS (
      SELECT h.workspace,h.id,item.value FROM evidence_holds h, json_each(h.record,'$.evidenceIds') item
      WHERE h.revision=1 AND NOT EXISTS (
        SELECT 1 FROM evidence_holds r WHERE r.workspace=h.workspace AND r.id=h.id AND r.revision=2)
    ), indexed AS (SELECT workspace,hold_id,upload_id FROM active_evidence_hold_items),
    missing AS (SELECT * FROM declared EXCEPT SELECT * FROM indexed),
    unexpected AS (SELECT * FROM indexed EXCEPT SELECT * FROM declared)
    SELECT 1 FROM missing UNION ALL SELECT 1 FROM unexpected LIMIT 1`,
    )
    .get();
  if (difference) throw new Error('Evidence hold membership differs from the recorded hold');

  const uploads = db.prepare(`
    SELECT h.workspace,h.upload_id,u.state,u.accepted_offset,u.expected_size
    FROM (SELECT DISTINCT workspace,upload_id FROM active_evidence_hold_items) h
    LEFT JOIN blob_uploads u ON u.workspace=h.workspace AND u.upload_id=h.upload_id`);
  const ranges = db.prepare(
    'SELECT start_byte,length(bytes) AS size FROM blob_chunks WHERE workspace=? AND upload_id=? ORDER BY start_byte',
  );
  for (const item of uploads.iterate()) {
    if (!item.state || item.state === 'CANCELLED') throw new Error('Held upload is missing or was discarded');
    if (item.state === 'VERIFIED') {
      // The original's size and SHA-256 are checked independently.
      if (item.accepted_offset !== item.expected_size)
        throw new Error('Held upload receipt differs from its verified size');
      continue;
    }
    let end = 0;
    for (const chunk of ranges.iterate(item.workspace, item.upload_id)) {
      if (chunk.start_byte !== end) throw new Error('Held upload range is incomplete');
      end += chunk.size;
    }
    if (end !== item.accepted_offset) throw new Error('Held upload range differs from the recorded offset');
  }
}

function inspectDatabase(
  file,
  decisions = [],
  receipts = [],
  {
    caseId,
    publicationId,
    trialPolicy,
    origin,
    publicDecisionId,
    assessmentCase,
    readingComparison,
    observationAssessment,
    collection,
    intervalAccounting,
    eligibilitySource,
    withdrawalDecisionId,
    rosterRegister,
    selectionList,
    selectionDraft,
    teamPapers,
    selectionRegister,
    checkCurrent,
    officeCloseout,
    fieldRegisterDigest,
    dispositionIds,
    readDispositions,
    notices,
    collectedOriginals,
  } = {},
) {
  // The snapshot is standalone and checkpointed. Immutable access also avoids creating WAL sidecars on read-only media.
  const uri = pathToFileURL(file);
  uri.searchParams.set('immutable', '1');
  uri.searchParams.set('mode', 'ro');
  const db = new DatabaseSync(uri.href, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    const identity = inspectLedger(db);
    verifyLedgerIntegrity(db);
    const schema = db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all();

    checkHeldUploads(db);
    let verifiedBlobs = 0;
    const originals = db.prepare(
      "SELECT workspace,upload_id,expected_size,expected_digest FROM blob_uploads WHERE state='VERIFIED'",
    );
    const chunks = db.prepare(
      'SELECT start_byte,bytes FROM blob_chunks WHERE workspace=? AND upload_id=? ORDER BY start_byte',
    );
    for (const item of originals.iterate()) {
      let offset = 0;
      const hash = createHash('sha256');
      for (const part of chunks.iterate(item.workspace, item.upload_id)) {
        if (part.start_byte !== offset) throw new Error('Verified blob range is incomplete');
        hash.update(part.bytes);
        offset += part.bytes.byteLength;
      }
      if (offset !== item.expected_size || `sha256:${hash.digest('hex')}` !== item.expected_digest)
        throw new Error('Verified blob content differs from ledger');
      if (item.workspace === identity.workspaceId) collectedOriginals?.delete(item.expected_digest);
      verifiedBlobs++;
    }
    if (collectedOriginals?.size)
      throw new Error('Collected original is missing from the archive: ' + collectedOriginals.values().next().value);
    return {
      metadata: {
        ...identity,
        schemaSha256: createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
        verifiedBlobs,
      },
      ...(officeCloseout && {
        officeInventory: archivedOfficeInventory(db, identity, fieldRegisterDigest, dispositionIds),
      }),
      ...(readDispositions && {
        dispositions: meetCaseDispositions(db, identity.workspaceId, identity.meetId, readDispositions),
      }),
      ...(selectionDraft && {
        selection: draftArchivedSelection(db, identity, selectionDraft.publicationId, selectionDraft.roundId),
      }),
      ...(selectionList && {
        selection: checkArchivedSelection(db, identity, selectionList, checkCurrent, teamPapers, selectionRegister),
      }),
      ...(rosterRegister && { rosterHistory: readArchivedRosterRegister(db, identity, rosterRegister) }),
      ...(eligibilitySource && { eligibilityReviews: readEligibilityReviews(db, identity, eligibilitySource) }),
      ...(withdrawalDecisionId && { withdrawal: readArchivedSelectionWithdrawal(db, identity, withdrawalDecisionId) }),
      ...(collection && { collectionReport: readFiledCollection(db, identity, collection) }),
      ...(intervalAccounting && { intervalReport: readArchivedIntervalAccounting(db, identity, intervalAccounting) }),
      ...(observationAssessment && {
        assessmentReport: assessArchivedObservation(db, identity, observationAssessment),
      }),
      ...(readingComparison && { readingReport: readFiledReadingComparison(db, identity, readingComparison) }),
      ...(assessmentCase && { assessment: readAssessmentPapers(db, identity, assessmentCase) }),
      ...(publicDecisionId && { publicRuling: readPublicRuling(db, identity, publicDecisionId) }),
      ...(origin && { register: readArchivedOrigin(db, identity, origin) }),
      ...(caseId && { history: readArchivedCase(db, identity, caseId) }),
      ...(publicationId && {
        publication:
          trialPolicy === undefined
            ? replayArchivedPublication(db, identity, publicationId)
            : comparePublicationRules(db, identity, publicationId, trialPolicy),
      }),
      comparisons: {
        decisions: compareDecisions(db, identity.workspaceId, decisions),
        receipts: compareReceipts(db, identity.workspaceId, receipts),
        ...(notices?.length && { notices: compareNotices(db, identity.workspaceId, notices) }),
      },
    };
  } finally {
    db.close();
  }
}

async function syncDirectory(dir) {
  // Windows does not expose POSIX directory fsync. Files are flushed before publication on all platforms.
  if (process.platform === 'win32') return;
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncFile(file) {
  const handle = await open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Create the Windows staging root with a protected DACL at creation. Both files and directories inherit it.
// Directory.Move publishes the whole tree atomically and refuses even an empty existing destination.
const privateWindowsDirectory = `
  $ErrorActionPreference = 'Stop'
  $stage = $env:SAIKA_ARCHIVE_STAGE
  $target = $env:SAIKA_ARCHIVE_DESTINATION
  if ($target) {
    try { [IO.Directory]::Move($stage, $target) }
    catch {
      if ([IO.Directory]::Exists($target) -or [IO.File]::Exists($target)) { exit 17 }
      throw
    }
    exit 0
  }
  if ([IO.Directory]::Exists($stage) -or [IO.File]::Exists($stage)) { exit 17 }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  $inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inheritance, 'None', 'Allow'))
  $folder = [IO.Directory]::CreateDirectory($stage, $acl)
  try {
    $actual = $folder.GetAccessControl()
    $type = [Security.Principal.SecurityIdentifier]
    $rules = @($actual.GetAccessRules($true, $true, $type))
    if (($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$actual.AreAccessRulesProtected -or
        $actual.GetOwner($type).Value -ne $sid.Value -or $rules.Count -ne 1 -or
        $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow' -or
        $rules[0].InheritanceFlags -ne $inheritance -or $rules[0].PropagationFlags -ne 'None' -or
        $rules[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl) {
      throw 'The destination does not enforce an owner-only directory ACL.'
    }
  } catch {
    $folder.Delete($false)
    throw
  }
`;

async function windowsDirectory(stage, destination = '') {
  try {
    await promisify(execFile)(
      join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(privateWindowsDirectory, 'utf16le').toString('base64'),
      ],
      {
        windowsHide: true,
        env: { ...process.env, SAIKA_ARCHIVE_STAGE: stage, SAIKA_ARCHIVE_DESTINATION: destination },
      },
    );
  } catch (error) {
    if (error.code === 17) throw Object.assign(new Error('Archive destination already exists'), { code: 'EEXIST' });
    throw new Error('Could not create or publish a private Windows archive directory', { cause: error });
  }
}

export async function publishDirectory(destination, subdirectory, produce) {
  const target = resolve(destination);
  const parent = dirname(target);
  const windows = process.platform === 'win32';
  const stage = windows
    ? join(parent, '.saika-archive-' + randomUUID())
    : await mkdtemp(join(parent, '.saika-archive-'));
  if (windows) await windowsDirectory(stage);
  let reserved = false;
  try {
    const files = windows ? join(stage, subdirectory) : stage;
    if (windows) await mkdir(files);
    const result = await produce(files);
    if (windows) {
      await windowsDirectory(stage, target);
    } else {
      await syncDirectory(stage);
      await mkdir(target, { mode: 0o700 });
      reserved = true;
      await rename(stage, join(target, subdirectory));
      await syncDirectory(target);
      await syncDirectory(parent);
    }
    return result;
  } catch (error) {
    if (reserved) await rm(target, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function writePrivateJson(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await syncFile(path);
}

export async function exportLegacyRuling(database, caseId, entryId, destination, expectedSha256) {
  if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256))
    throw new Error('Supply the independently recorded SHA-256 of the closed legacy database.');
  const source = resolve(database);
  async function checkStandalone() {
    if (!(await lstat(source)).isFile()) throw new Error('Supply a standalone legacy Director database file.');
    for (const suffix of ['-wal', '-journal', '-shm']) {
      try {
        await lstat(source + suffix);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      throw new Error('The legacy source has journal sidecars. Supply a closed, standalone database copy.');
    }
  }
  await checkStandalone();
  return publishDirectory(destination, 'report', async (stage) => {
    const copy = join(stage, 'source.sqlite');
    await pipeline(createReadStream(source), createWriteStream(copy, { flags: 'wx', mode: 0o600 }));
    const { sha256 } = await digestFile(copy);
    if (sha256 !== expectedSha256) throw new Error('Legacy database SHA-256 mismatch.');
    await checkStandalone();
    const report = readLegacyProtestRuling(copy, sha256, caseId, entryId);
    await rm(copy);
    const file = join(stage, 'ruling.json');
    await writePrivateJson(file, report);
    return { source: report.source, file: 'report/ruling.json', ...(await digestFile(file)) };
  });
}

export async function createArchive(database, destination) {
  const source = localLedgerPath(database);
  return publishDirectory(destination, 'snapshot', async (stage) => {
    const target = join(stage, databaseName);
    const live = new DatabaseSync(source, { readOnly: true });
    let runtime;
    try {
      live.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=5000');
      inspectLedger(live);
      runtime = sqliteRuntime(live);
      await backup(live, target);
    } finally {
      live.close();
    }
    await chmod(target, 0o600);
    await syncFile(target);
    const { metadata } = inspectDatabase(target);
    const file = await digestFile(target);
    const manifest = {
      format: 'saika-node-archive-v1',
      state: 'COMPLETE',
      createdAt: new Date().toISOString(),
      runtime,
      metadata,
      file,
    };
    await writePrivateJson(join(stage, manifestName), manifest);
    return manifest;
  });
}

// The custody directory belongs to one backup series. Failed attempts never replace its last completed receipt.
export async function protectArchive(database, root, receiptDirectory, evidenceFile) {
  const archiveRoot = resolve(root);
  const media = await verifyBackupMedia(database, archiveRoot, evidenceFile);
  const custody = await realpath(receiptDirectory);
  const archivePath = await realpath(archiveRoot);
  if (custody === archivePath || custody.startsWith(archivePath + sep))
    throw new Error('Keep the status receipts outside the destination that can become unavailable.');
  await readProtectionStatus(archiveRoot, custody);
  const snapshotStartedMs = Date.now();
  const id = snapshotStartedMs + '-' + randomUUID();
  const destination = join(archiveRoot, id);
  const created = await createArchive(database, destination);
  const verified = await verifyArchive(destination, created.file.sha256, [], [], database);
  if (verified.storageComparison.filesystem !== 'DIFFERENT')
    throw new Error('Could not verify separate mounted filesystems.');
  const receipt = {
    format: 'saika-office-protection-v1',
    id,
    archiveRoot,
    snapshotStartedMs,
    archiveSha256: verified.file.sha256,
    workspaceId: verified.metadata.workspaceId,
    meetId: verified.metadata.meetId,
    coverage: archivedCoverage(join(destination, 'snapshot', databaseName)),
    media,
    confirmedMs: Date.now(),
  };
  if (receipt.confirmedMs < snapshotStartedMs) throw new Error('Clock moved backwards during backup.');
  const series = {
    workspaceId: receipt.workspaceId,
    meetId: receipt.meetId,
    sourcePath: media.sourcePath,
    archiveRoot,
  };
  const binding = join(custody, 'series');
  try {
    await publishDirectory(binding, 'evidence', (dir) => writePrivateJson(join(dir, 'identity.json'), series));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = JSON.parse(await readFile(join(binding, 'evidence', 'identity.json'), 'utf8'));
    if (!isDeepStrictEqual(existing, series))
      throw new Error('Receipt directory belongs to a different backup series.');
  }
  await publishDirectory(join(custody, id), 'evidence', async (dir) =>
    writePrivateJson(join(dir, 'receipt.json'), receipt),
  );
  return receipt;
}

async function compareStorage(database, snapshot, { workspaceId, meetId }) {
  const source = localLedgerPath(database);
  const [liveFile, archiveFile] = await Promise.all([stat(source, { bigint: true }), stat(snapshot, { bigint: true })]);
  checkLedgerFile({ database: source, workspaceId, meetId, mode: 'RECOVERY' });
  // Different filesystems can be partitions or virtual disks backed by one physical device.
  const filesystem =
    !liveFile.dev || !archiveFile.dev ? 'UNKNOWN' : liveFile.dev === archiveFile.dev ? 'SAME' : 'DIFFERENT';
  return { filesystem, independentStorageConfirmed: false };
}

async function inspectArchive(archive, expectedSha256, decisions, receipts, options) {
  if (expectedSha256 !== undefined && (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)))
    throw new Error('Invalid expected archive digest');
  const snapshot = join(resolve(archive), 'snapshot');
  if (!(await lstat(snapshot)).isDirectory()) throw new Error('Invalid archive directory');
  if (!isDeepStrictEqual((await readdir(snapshot)).sort(), [databaseName, manifestName].sort()))
    throw new Error('Incomplete or unexpected archive contents');
  const manifestPath = join(snapshot, manifestName);
  const stat = await lstat(manifestPath);
  if (!stat.isFile() || stat.size > 65536 || !(await lstat(join(snapshot, databaseName))).isFile())
    throw new Error('Invalid archive files');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (
    manifest?.format !== 'saika-node-archive-v1' ||
    manifest.state !== 'COMPLETE' ||
    !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !manifest.runtime?.node ||
    !manifest.runtime.sqlite ||
    !manifest.runtime.sqliteSourceId
  ) {
    throw new Error('Invalid or incomplete archive manifest');
  }
  const file = join(snapshot, databaseName);
  const actual = await digestFile(file);
  if (!isDeepStrictEqual(actual, manifest.file)) throw new Error('Archive database checksum mismatch');
  if (expectedSha256 !== undefined && actual.sha256 !== expectedSha256)
    throw new Error('Snapshot does not match the expected archive digest');
  const { metadata, ...observations } = inspectDatabase(file, decisions, receipts, options);
  if (!isDeepStrictEqual(metadata, manifest.metadata)) throw new Error('Archive database metadata mismatch');
  // An external comparison is an observation by this verifier, never an assertion from the archive.
  delete manifest.storageComparison;
  delete manifest.verifiedDecisions;
  delete manifest.verifiedReceipts;
  delete manifest.verifiedPublication;
  return { manifest, ...observations };
}

export async function inspectMeetDispositions(archive, expectedSha256, ids) {
  if (!expectedSha256) throw new Error('Supply the independently retained archive SHA-256.');
  const { dispositions } = await inspectArchive(archive, expectedSha256, [], [], { readDispositions: ids });
  return dispositions;
}

export async function inspectOfficeCloseout(
  archive,
  expectedSha256,
  originalFiles = [],
  fieldRegisterDigest,
  dispositionIds,
) {
  if (!expectedSha256) throw new Error('Supply the independently retained archive SHA-256.');
  const digests = new Set();
  for (const filename of originalFiles) {
    const file = await open(filename, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      digests.add((await measureOriginal(file)).expectedDigest);
    } finally {
      await file.close();
    }
  }
  const { manifest, officeInventory } = await inspectArchive(archive, expectedSha256, [], [], {
    officeCloseout: true,
    fieldRegisterDigest,
    dispositionIds,
    collectedOriginals: new Set(digests),
  });
  return {
    format: 'saika-office-closeout-v1',
    workspaceId: manifest.metadata.workspaceId,
    meetId: manifest.metadata.meetId,
    archiveSha256: manifest.file.sha256,
    verifiedOriginals: manifest.metadata.verifiedBlobs,
    ...(digests.size && {
      collectedOriginals: {
        distinctContents: digests.size,
        listSha256: createHash('sha256')
          .update([...digests].sort().join('\n'))
          .digest('hex'),
      },
    }),
    ...officeInventory,
  };
}

export async function compareVenueOrigin(
  senderArchive,
  receiverArchive,
  nodeId,
  epoch,
  senderPin,
  receiverPin,
  publicKey,
) {
  validateRecord('Id', nodeId);
  validateRecord('Id', epoch);
  async function inspect(path, pin, sender, through) {
    const { manifest, register } = await inspectArchive(path, pin, [], [], {
      origin: { nodeId, epoch, sender, through, publicKey },
    });
    return { ...register, archiveSha256: manifest.file.sha256 };
  }
  let sender = await inspect(senderArchive, senderPin, true);
  const receiver = await inspect(receiverArchive, receiverPin, false, sender.contiguousThrough);
  if (
    sender.sourceStreamId !== receiver.sourceStreamId ||
    sender.keyFingerprint !== receiver.keyFingerprint ||
    sender.identity.nodeId === receiver.identity.nodeId
  )
    throw new Error('The archives do not identify the same origin on independent office nodes.');
  if (sender.comparedThrough !== receiver.comparedThrough)
    sender = await inspect(senderArchive, sender.archiveSha256, true, receiver.comparedThrough);
  const source = BigInt(sender.contiguousThrough),
    received = BigInt(receiver.contiguousThrough);
  let state = 'MATCH',
    remaining;
  const matched = sender.prefixSha256 === receiver.prefixSha256;
  if (!matched) state = 'CONFLICTING_PREFIX';
  else if (sender.contiguousThrough !== sender.highestStored || receiver.contiguousThrough !== receiver.highestStored)
    state = 'INCOMPLETE_SEQUENCE';
  else if (source !== received) {
    state = source < received ? 'RECEIVER_HAS_LATER_MARKERS' : 'SENDER_HAS_LATER_MARKERS';
    remaining = {
      first: String((source < received ? source : received) + 1n),
      last: String(source < received ? received : source),
    };
  }
  return {
    state,
    originNodeId: nodeId,
    originEpoch: epoch,
    sourceStreamId: sender.sourceStreamId,
    commonThrough: matched ? receiver.comparedThrough : null,
    remaining,
    sender,
    receiver,
  };
}

export async function verifyArchive(
  archive,
  expectedSha256,
  expectedDecisions = [],
  expectedReceipts = [],
  compareStorageWith,
  publicationId,
  documentSha256,
) {
  if (publicationId !== undefined) validateRecord('Id', publicationId);
  if (documentSha256 !== undefined && (!publicationId || !/^[0-9a-f]{64}$/.test(documentSha256)))
    throw new Error('Expected a publication ID and a SHA-256 digest for the issued document');
  const { manifest, comparisons, publication } = await inspectArchive(
    archive,
    expectedSha256,
    expectedDecisions,
    expectedReceipts,
    { publicationId },
  );
  if (publication) {
    if (documentSha256 !== undefined && publication.artifact.digest !== 'sha256:' + documentSha256)
      throw new Error('Reproduced document differs from the independent digest');
    manifest.verifiedPublication = publication;
  }
  for (const row of [...comparisons.decisions, ...comparisons.receipts]) {
    const kind = row.decisionId ? 'Decision' : 'Receipt';
    const id = row.decisionId ?? row.receiptNumber;
    if (row.status === 'MISSING')
      throw new Error('Expected ' + kind.toLowerCase() + ' is missing from the archive: ' + id);
    if (row.status === 'DIFFERENT') throw new Error(kind + ' differs from the independent record: ' + id);
  }
  if (compareStorageWith !== undefined)
    manifest.storageComparison = await compareStorage(
      compareStorageWith,
      join(resolve(archive), 'snapshot', databaseName),
      manifest.metadata,
    );
  if (expectedReceipts.length) manifest.verifiedReceipts = expectedReceipts.map((record) => record.receiptNumber);
  if (expectedDecisions.length) manifest.verifiedDecisions = expectedDecisions.map((record) => record.decisionId);
  return manifest;
}

export async function restoreArchive(
  archive,
  destination,
  expectedSha256,
  expectedDecisions = [],
  expectedReceipts = [],
) {
  const source = await realpath(archive);
  const target = join(await realpath(dirname(resolve(destination))), basename(resolve(destination)));
  const relation = relative(source, target);
  if (!relation || (relation !== '..' && !relation.startsWith('..' + sep) && !isAbsolute(relation))) {
    throw new Error('Restore destination must be outside the archive');
  }
  const original = await verifyArchive(source, expectedSha256, expectedDecisions, expectedReceipts);
  return publishDirectory(localLedgerPath(target), 'recovery', async (stage) => {
    const data = join(stage, databaseName);
    // Copy bytes into a newly created file so an imported archive's ACL cannot be copied onto the recovered ledger.
    await pipeline(
      createReadStream(join(source, 'snapshot', databaseName)),
      createWriteStream(data, { flags: 'wx', mode: 0o600 }),
    );
    await chmod(data, 0o600);
    if (!isDeepStrictEqual(await digestFile(data), original.file)) throw new Error('Archive changed during restore');
    const restoredAt = new Date().toISOString();
    const db = new DatabaseSync(data);
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL; BEGIN IMMEDIATE');
      db.exec(`CREATE TABLE IF NOT EXISTS saika_recovery_hold (
        archive_sha256 TEXT NOT NULL, restored_at TEXT NOT NULL, PRIMARY KEY(archive_sha256,restored_at)
      ) STRICT`);
      db.prepare('INSERT INTO saika_recovery_hold(archive_sha256,restored_at) VALUES (?,?)').run(
        original.file.sha256,
        restoredAt,
      );
      db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }
    await syncFile(data);
    const { metadata } = inspectDatabase(data);
    const file = await digestFile(data);
    const receipt = {
      format: 'saika-node-restore-v1',
      state: 'RECOVERY_HOLD',
      archiveSha256: original.file.sha256,
      ...(original.verifiedReceipts && { verifiedReceipts: original.verifiedReceipts }),
      ...(original.verifiedDecisions && { verifiedDecisions: original.verifiedDecisions }),
      restoredAt,
      metadata,
      file,
    };
    await writePrivateJson(join(stage, 'restore.json'), receipt);
    return receipt;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const {
      positionals: [command, ...args],
      values,
    } = parseArgs({
      options: {
        sha256: { type: 'string' },
        origin: { type: 'string' },
        epoch: { type: 'string' },
        publication: { type: 'string' },
        'protocol-sha256': { type: 'string' },
        'selection-register': { type: 'string' },
        policy: { type: 'string' },
        paper: { type: 'string', multiple: true, default: [] },
        'document-sha256': { type: 'string' },
        case: { type: 'string' },
        'other-sha256': { type: 'string' },
        'origin-key': { type: 'string' },
        'check-current': { type: 'boolean' },
        'archive-receipt': { type: 'string' },
        'storage-evidence': { type: 'string' },
        'compare-storage-with': { type: 'string' },
        decision: { type: 'string', multiple: true, default: [] },
        receipt: { type: 'string', multiple: true, default: [] },
        notice: { type: 'string', multiple: true, default: [] },
      },
      allowPositionals: true,
    });
    if (values['protocol-sha256'] !== undefined) {
      if (!['verify', 'restore'].includes(command)) throw new Error('--protocol-sha256 requires verify or restore');
      requireOfficeProtocol(values['protocol-sha256']);
    }
    if (values['check-current'] && command !== 'check-selection')
      throw new Error('--check-current requires check-selection');
    if (values.notice.length && command !== 'compare-records') throw new Error('--notice requires compare-records');
    const compareWith = values['compare-storage-with'];
    if (values['origin-key'] !== undefined && command !== 'compare-origin')
      throw new Error('--origin-key requires compare-origin');
    if (values.policy !== undefined && command !== 'compare-rules') throw new Error('--policy requires compare-rules');
    const inspectDocument = ['inspect-result', 'inspect-return'].includes(command);
    if (values.paper.length && !inspectDocument) throw new Error('--paper requires inspect-result or inspect-return');
    if (values.publication !== undefined && !['verify', 'compare-rules'].includes(command))
      throw new Error('--publication requires verify or compare-rules');
    if (values['document-sha256'] !== undefined && !inspectDocument && !['verify', 'compare-rules'].includes(command))
      throw new Error('--document-sha256 requires verify, compare-rules, inspect-result or inspect-return');
    if (compareWith !== undefined && (command !== 'verify' || !compareWith))
      throw new Error('--compare-storage-with requires verify and a source ledger path');
    let result;
    if (values['selection-register'] !== undefined && command !== 'compare-ranking-papers')
      throw new Error('--selection-register requires compare-ranking-papers');
    if (values.case !== undefined && command !== 'compare-case') throw new Error('--case requires compare-case');
    if (values['other-sha256'] !== undefined && !['compare-case', 'compare-origin'].includes(command))
      throw new Error('--other-sha256 requires two archives');
    if ((values.origin !== undefined || values.epoch !== undefined) && command !== 'compare-origin')
      throw new Error('--origin and --epoch require compare-origin');
    if (values['archive-receipt'] !== undefined && !['protect', 'protection-status'].includes(command))
      throw new Error('--archive-receipt requires protect or protection-status');
    if (values['storage-evidence'] !== undefined && command !== 'protect')
      throw new Error('--storage-evidence requires protect');
    if (command === 'protect' && args.length === 2 && values['archive-receipt'] && values['storage-evidence']) {
      try {
        result = await protectArchive(args[0], args[1], values['archive-receipt'], values['storage-evidence']);
      } catch (error) {
        const protection = await readProtectionStatus(args[1], values['archive-receipt']).catch(() => ({
          state: 'RECEIPT_UNAVAILABLE',
          recoveryPointAgeMs: null,
          lastVerified: null,
        }));
        console.log(JSON.stringify({ state: 'BACKUP_FAILED', protection }, null, 2));
        throw error;
      }
    } else if (command === 'protection-status' && args.length === 1 && values['archive-receipt']) {
      result = await readProtectionStatus(args[0], values['archive-receipt']);
    } else if (command === 'protocol-info' && process.argv.length === 3) {
      result = officeProtocol();
    } else if (
      command === 'export-legacy-ruling' &&
      args.length === 4 &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      result = await exportLegacyRuling(...args, values.sha256);
    } else if (
      inspectDocument &&
      args.length === 1 &&
      !values.receipt.length &&
      !values.decision.length &&
      values.sha256 === undefined
    ) {
      const inspect = command === 'inspect-return' ? inspectVenueReturn : inspectResultCopy;
      result = await inspect(args[0], values.paper, values['document-sha256']);
    } else if (
      command === 'draft-selection' &&
      args.length === 3 &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      const { manifest, selection } = await inspectArchive(args[0], values.sha256, [], [], {
        selectionDraft: { publicationId: validateRecord('Id', args[1]), roundId: validateRecord('Id', args[2]) },
      });
      result = { archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256, ...selection };
      if (!['DRAFT', 'FILED_SELECTION'].includes(selection.state)) process.exitCode = 2;
    } else if (
      ((command === 'check-selection' && args.length === 2) ||
        (command === 'compare-ranking-papers' && args.length === 4)) &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      const selectionList = await readLocalRecord(args[1]);
      const { manifest, selection } = await inspectArchive(args[0], values.sha256, [], [], {
        selectionList,
        checkCurrent: values['check-current'] || command === 'compare-ranking-papers',
        ...(command === 'compare-ranking-papers' && {
          teamPapers: await Promise.all(args.slice(2).map((file) => readLocalRecord(file))),
          ...(values['selection-register'] !== undefined && {
            selectionRegister: await readLocalRecord(values['selection-register']),
          }),
        }),
      });
      result = { archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256, ...selection };
      if (!['CONSISTENT_WITH_ISSUED_RANKS', 'CONSISTENT_WITH_FILED_RULING'].includes(selection.state))
        process.exitCode = 2;
    } else if (
      command === 'selection-withdrawal' &&
      args.length === 2 &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      const withdrawalDecisionId = validateRecord('Id', args[1]);
      const { manifest, withdrawal } = await inspectArchive(args[0], values.sha256, [], [], { withdrawalDecisionId });
      result = { archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256, ...withdrawal };
      if (withdrawal.state !== 'CONFIRMED') process.exitCode = 2;
    } else if (
      command === 'roster-history' &&
      args.length === 3 &&
      args[2].trim() &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      const rosterRegister = { eventId: validateRecord('Id', args[1]), teamId: args[2] };
      const { manifest, rosterHistory } = await inspectArchive(args[0], values.sha256, [], [], { rosterRegister });
      result = { archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256, ...rosterHistory };
      if (!rosterHistory.dispositions.length || rosterHistory.dispositions.some((item) => item.reviewRequired))
        process.exitCode = 2;
    } else if (
      command === 'eligibility-reviews' &&
      args.length === 3 &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      const eligibilitySource = { decisionId: validateRecord('Id', args[1]), entryId: validateRecord('Id', args[2]) };
      const { manifest, eligibilityReviews } = await inspectArchive(args[0], values.sha256, [], [], {
        eligibilitySource,
      });
      result = { archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256, ...eligibilityReviews };
      if (!['REVIEW_CASES_FILED', 'PAPER_REVIEWS_CONFIRMED'].includes(eligibilityReviews.state)) process.exitCode = 2;
    } else if (
      command === 'inspect-collection' &&
      args.length === 3 &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      const collection = { caseId: validateRecord('Id', args[1]), planDigest: validateRecord('Digest', args[2]) };
      const { manifest, collectionReport } = await inspectArchive(args[0], values.sha256, [], [], { collection });
      result = { archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256, ...collectionReport };
      if (collectionReport.missingRequiredSegmentIds.length || collectionReport.unresolvedSealedSegmentIds?.length)
        process.exitCode = 2;
    } else if (
      command === 'check-filed-interval' &&
      args.length === 4 &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      const intervalAccounting = {
        decisionId: validateRecord('Id', args[1]),
        attemptId: validateRecord('Id', args[2]),
        intervalId: validateRecord('Id', args[3]),
      };
      const { manifest, intervalReport } = await inspectArchive(args[0], values.sha256, [], [], { intervalAccounting });
      result = { archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256, ...intervalReport };
      if (intervalReport.state !== 'NO_OVERLAP_IN_FILED_PAPERS') process.exitCode = 2;
    } else if (
      command === 'export-observation-assessment' &&
      args.length === 5 &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      if (!values.sha256) throw new Error('Supply the independently recorded SHA-256 of the closed archive.');
      const observationAssessment = {
        decisionId: validateRecord('Id', args[1]),
        entryId: validateRecord('Id', args[2]),
        sourceDigest: validateRecord('Digest', args[3]),
      };
      const { manifest, assessmentReport } = await inspectArchive(args[0], values.sha256, [], [], {
        observationAssessment,
      });
      result = await publishDirectory(args[4], 'report', async (stage) => {
        const file = join(stage, 'assessment.json');
        await writePrivateJson(file, {
          archiveSha256: manifest.file.sha256,
          archivedAt: manifest.createdAt,
          ...assessmentReport,
        });
        return { file: 'report/assessment.json', ...(await digestFile(file)) };
      });
    } else if (
      command === 'compare-filed-readings' &&
      args.length === 4 &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      const readingComparison = {
        decisionId: validateRecord('Id', args[1]),
        entryId: validateRecord('Id', args[2]),
        sourceDigest: validateRecord('Digest', args[3]),
      };
      const { manifest, readingReport } = await inspectArchive(args[0], values.sha256, [], [], { readingComparison });
      result = { archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256, ...readingReport };
      if (readingReport.state !== 'REPORTED_VALUES_AGREE') process.exitCode = 2;
    } else if (
      command === 'assessment-papers' &&
      args.length === 3 &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      const assessmentCase = {
        caseId: validateRecord('Id', args[1]),
        subjectDigest: validateRecord('Digest', args[2]),
      };
      const { manifest, assessment } = await inspectArchive(args[0], values.sha256, [], [], { assessmentCase });
      result = { archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256, ...assessment };
    } else if (command === 'public-ruling' && args.length === 2 && !values.decision.length && !values.receipt.length) {
      const publicDecisionId = validateRecord('Id', args[1]);
      const { manifest, publicRuling } = await inspectArchive(args[0], values.sha256, [], [], { publicDecisionId });
      result = { archivedAt: manifest.createdAt, ...publicRuling };
    } else if (command === 'compare-rules' && args.length === 1 && !values.decision.length && !values.receipt.length) {
      const publicationId = validateRecord('Id', values.publication);
      if (!values.policy) throw new Error('Supply a qualification ranking policy with --policy');
      const trialPolicy = await readLocalRecord(values.policy);
      const { manifest, publication } = await inspectArchive(args[0], values.sha256, [], [], {
        publicationId,
        trialPolicy,
      });
      if (
        values['document-sha256'] !== undefined &&
        publication.issuedDocumentDigest !== 'sha256:' + values['document-sha256']
      )
        throw new Error('Issued document differs from the independent digest');
      result = {
        archiveSha256: manifest.file.sha256,
        workspaceId: manifest.metadata.workspaceId,
        meetId: manifest.metadata.meetId,
        ...publication,
      };
      if (publication.state === 'UNRESOLVED') process.exitCode = 2;
    } else if (command === 'compare-origin' && args.length === 2 && !values.receipt.length && !values.decision.length) {
      let publicKey;
      if (values['origin-key'] !== undefined) {
        const pem = await readLocalRecord(values['origin-key']);
        if (!pem.toString('utf8').trimStart().startsWith('-----BEGIN PUBLIC KEY-----'))
          throw new Error('Expected an origin public signing key in PEM format.');
        publicKey = createPublicKey(pem);
      }
      result = await compareVenueOrigin(
        args[0],
        args[1],
        values.origin,
        values.epoch,
        values.sha256,
        values['other-sha256'],
        publicKey,
      );
      if (result.state !== 'MATCH') process.exitCode = 2;
    } else if (command === 'compare-case' && args.length === 2 && !values.receipt.length && !values.decision.length) {
      const caseId = validateRecord('Id', values.case);
      const left = await inspectArchive(args[0], values.sha256, [], [], { caseId });
      const right = await inspectArchive(args[1], values['other-sha256'], [], [], { caseId });
      result = compareArchivedCases(left, right, caseId);
      if (result.state !== 'MATCH') process.exitCode = 2;
    } else if (
      command === 'create' &&
      args.length === 2 &&
      values.sha256 === undefined &&
      !values.decision.length &&
      !values.receipt.length
    ) {
      result = await createArchive(...args);
    } else if (
      (['verify', 'compare-records'].includes(command) && args.length === 1) ||
      (command === 'restore' && args.length === 2)
    ) {
      const loadRecords = async (files) => {
        const records = [];
        for (const file of files) records.push(parseWireJson(await readFile(file)));
        return records;
      };
      const decisions = await loadRecords(values.decision);
      const receipts = await loadRecords(values.receipt);
      if (command === 'compare-records') {
        const notices = await loadRecords(values.notice);
        if (!decisions.length && !receipts.length && !notices.length)
          throw new Error('Supply at least one independent receipt, decision or service notice.');
        const { manifest, comparisons } = await inspectArchive(args[0], values.sha256, decisions, receipts, {
          notices,
        });
        const { workspaceId, meetId } = manifest.metadata;
        result = {
          workspaceId,
          meetId,
          archiveSha256: manifest.file.sha256,
          archivedAt: manifest.createdAt,
          ...comparisons,
        };
        if (Object.values(comparisons).some((rows) => rows.some((row) => row.status !== 'MATCH'))) process.exitCode = 2;
      } else if (command === 'verify') {
        result = await verifyArchive(
          args[0],
          values.sha256,
          decisions,
          receipts,
          compareWith,
          values.publication,
          values['document-sha256'],
        );
      } else {
        result = await restoreArchive(args[0], args[1], values.sha256, decisions, receipts);
      }
    } else
      throw new Error(
        'Usage: archive.mjs export-observation-assessment ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST NEW_DIRECTORY --sha256 LEDGER_SHA256 | inspect-collection ARCHIVE CASE_ID PLAN_DIGEST --sha256 LEDGER_SHA256 | protect DATABASE ARCHIVE_ROOT --storage-evidence FILE --archive-receipt RECEIPT_DIRECTORY | protection-status ARCHIVE_ROOT --archive-receipt RECEIPT_DIRECTORY | protocol-info | export-legacy-ruling LEGACY_DATABASE CASE_ID ENTRY_ID NEW_DIRECTORY --sha256 DIGEST | create DATABASE NEW_DIRECTORY | selection-withdrawal ARCHIVE DECISION_ID [--sha256 DIGEST] | check-filed-interval ARCHIVE DECISION_ID ATTEMPT_ID INTERVAL_ID [--sha256 DIGEST] | compare-filed-readings ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST [--sha256 DIGEST] | assessment-papers ARCHIVE CASE_ID SUBJECT_DIGEST [--sha256 DIGEST] | roster-history ARCHIVE EVENT_ID TEAM_ID [--sha256 DIGEST] | eligibility-reviews ARCHIVE DECISION_ID ENTRY_ID [--sha256 DIGEST] | public-ruling ARCHIVE DECISION_ID [--sha256 DIGEST] | compare-ranking-papers ARCHIVE FILED_LIST ORIGINAL_TEAMS REVISED_TEAMS [--selection-register FILE] [--sha256 DIGEST] | draft-selection ARCHIVE PUBLICATION_ID ROUND_ID [--sha256 DIGEST] | check-selection ARCHIVE FILED_LIST.json [--sha256 DIGEST] [--check-current] | inspect-return SHEET.json [--paper FILE] [--document-sha256 DIGEST] | inspect-result REPORT.html [--paper FILE] [--document-sha256 DIGEST] | compare-rules ARCHIVE --publication ID --policy FILE [--sha256 DIGEST] [--document-sha256 DIGEST] | compare-origin SENDER RECEIVER --origin NODE_ID --epoch STORE_EPOCH [--origin-key PUBLIC.pem] [--sha256 SENDER_DIGEST] [--other-sha256 RECEIVER_DIGEST] | compare-case LEFT RIGHT --case CASE_ID [--sha256 LEFT_DIGEST] [--other-sha256 RIGHT_DIGEST] | compare-records ARCHIVE [--sha256 DIGEST] [--receipt FILE] [--decision FILE] [--notice FILE] | verify ARCHIVE [--protocol-sha256 DIGEST] [--publication ID [--document-sha256 DIGEST]] [--compare-storage-with DATABASE] [--sha256 DIGEST] [--decision FILE] [--receipt FILE] | restore ARCHIVE NEW_DIRECTORY [--protocol-sha256 DIGEST] [--sha256 DIGEST] [--decision FILE] [--receipt FILE]',
      );
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
