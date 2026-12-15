// SPDX-License-Identifier: MIT
// Ledger archives: a checkpointed snapshot with its manifest in a private directory (`createArchive`), the
// checks every reader of an archive runs first (`inspectArchive`), verification against independently kept
// records (`verifyArchive`) and restoration into a recovery ledger on hold (`restoreArchive`). The archive
// readers in this folder run on the snapshot that inspectArchive opened and verified.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual } from 'node:util';

import { readClerkAttribution } from '@sasakiuri/saika-protocol/v3/clerk-attribution';

import {
  checkLedgerFile,
  inspectLedger,
  openLedgerReader,
  verifyLedgerIntegrity,
} from '../../ledger/ledger-format.mjs';
import { localLedgerPath } from '../../ledger/ledger-location.mjs';
import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { digestFile, publishDirectory, syncFile, writePrivateJson } from '../../ledger/private-directory.mjs';
import { createLedgerSection } from '../../ledger/schema.mjs';
import { sqliteRuntime } from '../../ledger/sqlite-runtime.mjs';
import { validateRecord } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';

import { replayArchivedPublication } from './archive-publication.mjs';

/** The snapshot's file names inside `ARCHIVE/snapshot`. */
export const databaseName = 'ledger.sqlite3';
const manifestName = 'manifest.json';

function recordStatus(stored, independent) {
  if (stored === undefined) return 'MISSING';
  return isDeepStrictEqual(stored, independent) ? 'MATCH' : 'DIFFERENT';
}

function compareDecisions(db, workspaceId, decisions) {
  if (!decisions.length) return [];
  const lookup = hasTable(db, 'procedure_records')
    ? db.prepare(
        `SELECT record FROM procedure_records WHERE workspace=? AND kind='decisions' AND id=? AND case_id=?
       AND json_extract(record,'$.decisionRevision')=? ORDER BY version DESC LIMIT 1`,
      )
    : undefined;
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
  const lookup = hasTable(db, 'procedure_records')
    ? db.prepare(
        "SELECT record FROM procedure_records WHERE workspace=? AND kind='notices' AND case_id=? AND id=? AND version=1",
      )
    : undefined;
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
  return receipts.map((receipt) => {
    const expected = validateRecord('ProcedureCase', readClerkAttribution(receipt, 'enteredBy'));
    if (expected.caseRevision !== '1') throw new Error('Expected the original receipt at revision 1');
    const row = filedReceipt(db, workspaceId, expected.caseId, { meetId: expected.scope.meetId });
    const stored = row && readClerkAttribution(JSON.parse(row.record), 'enteredBy');
    return { caseId: expected.caseId, receiptNumber: expected.receiptNumber, status: recordStatus(stored, expected) };
  });
}

/**
 * Compares independently kept records with the snapshot: each decision, original receipt and service notice is
 * MATCH, DIFFERENT or MISSING.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ workspaceId: string }} identity
 * @param {{ decisions?: any[], receipts?: any[], notices?: any[] }} records
 */
export function compareRecords(db, { workspaceId }, { decisions = [], receipts = [], notices = [] }) {
  return {
    decisions: compareDecisions(db, workspaceId, decisions),
    receipts: compareReceipts(db, workspaceId, receipts),
    ...(notices.length && { notices: compareNotices(db, workspaceId, notices) }),
  };
}

function checkHeldUploads(db) {
  if (!hasTable(db, 'evidence_holds')) return;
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

/**
 * @template T
 * @typedef {(db: import('node:sqlite').DatabaseSync, identity: any) => T} Reader A check run on a verified snapshot.
 */

/**
 * Opens a ledger snapshot read-only, checks its identity, integrity, held uploads and the content of every
 * verified original, then runs `read(db, identity)` on it.
 * @template T
 * @param {string} file
 * @param {Reader<T>} [read]
 * @returns {{ metadata: any, report: T }}
 */
function inspectDatabase(file, read) {
  // The snapshot is standalone and checkpointed. Immutable access also avoids creating WAL sidecars on read-only media.
  const db = openLedgerReader(file, { immutable: true });
  try {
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
      verifiedBlobs++;
    }
    return {
      metadata: {
        ...identity,
        schemaSha256: createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
        verifiedBlobs,
      },
      report: read?.(db, identity),
    };
  } finally {
    db.close();
  }
}

export async function createArchive(database, destination) {
  const source = localLedgerPath(database);
  return publishDirectory(destination, 'snapshot', async (stage) => {
    const target = join(stage, databaseName);
    const live = openLedgerReader(source);
    let runtime;
    try {
      live.exec('PRAGMA busy_timeout=5000');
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

async function compareStorage(database, snapshot, { workspaceId, meetId }) {
  const source = localLedgerPath(database);
  const [liveFile, archiveFile] = await Promise.all([stat(source, { bigint: true }), stat(snapshot, { bigint: true })]);
  checkLedgerFile({ database: source, workspaceId, meetId, mode: 'RECOVERY' });
  // Different filesystems can be partitions or virtual disks backed by one physical device.
  const filesystem =
    !liveFile.dev || !archiveFile.dev ? 'UNKNOWN' : liveFile.dev === archiveFile.dev ? 'SAME' : 'DIFFERENT';
  return { filesystem, independentStorageConfirmed: false };
}

/**
 * Checks an archive directory, its manifest and the SHA-256 of its snapshot (against `expectedSha256` when given),
 * then inspects the snapshot with `read` as inspectDatabase does.
 * @template T
 * @param {string} archive
 * @param {string | undefined} expectedSha256
 * @param {Reader<T>} [read]
 * @returns {Promise<{ manifest: any, report: T }>}
 */
export async function inspectArchive(archive, expectedSha256, read) {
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
  const { metadata, report } = inspectDatabase(file, read);
  if (!isDeepStrictEqual(metadata, manifest.metadata)) throw new Error('Archive database metadata mismatch');
  // An external comparison is an observation by this verifier, never an assertion from the archive.
  delete manifest.storageComparison;
  delete manifest.verifiedDecisions;
  delete manifest.verifiedReceipts;
  delete manifest.verifiedPublication;
  return { manifest, report };
}

/**
 * Verifies an archive and returns its manifest with this verifier's observations: the replayed publication
 * `publicationId` (matching the issued document `documentSha256` when given), the independent `decisions` and
 * `receipts` it contains, and the filesystem of the ledger `compareStorageWith`.
 * @param {string} archive
 * @param {{ sha256?: string, decisions?: any[], receipts?: any[], compareStorageWith?: string,
 *   publicationId?: string, documentSha256?: string }} [options]
 */
export async function verifyArchive(
  archive,
  {
    sha256: expectedSha256,
    decisions: expectedDecisions = [],
    receipts: expectedReceipts = [],
    compareStorageWith,
    publicationId,
    documentSha256,
  } = {},
) {
  if (publicationId !== undefined) validateRecord('Id', publicationId);
  if (documentSha256 !== undefined && (!publicationId || !/^[0-9a-f]{64}$/.test(documentSha256)))
    throw new Error('Expected a publication ID and a SHA-256 digest for the issued document');
  const {
    manifest,
    report: { publication, comparisons },
  } = await inspectArchive(archive, expectedSha256, (db, identity) => ({
    publication: publicationId === undefined ? undefined : replayArchivedPublication(db, identity, publicationId),
    comparisons: compareRecords(db, identity, { decisions: expectedDecisions, receipts: expectedReceipts }),
  }));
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

/**
 * Verifies an archive (as verifyArchive) and restores its snapshot into the new directory `destination` as a
 * recovery ledger on hold.
 * @param {string} archive
 * @param {string} destination
 * @param {{ sha256?: string, decisions?: any[], receipts?: any[] }} [options]
 */
export async function restoreArchive(archive, destination, { sha256, decisions = [], receipts = [] } = {}) {
  const source = await realpath(archive);
  const target = join(await realpath(dirname(resolve(destination))), basename(resolve(destination)));
  const relation = relative(source, target);
  if (!relation || (relation !== '..' && !relation.startsWith('..' + sep) && !isAbsolute(relation))) {
    throw new Error('Restore destination must be outside the archive');
  }
  const original = await verifyArchive(source, { sha256, decisions, receipts });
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
      createLedgerSection(db, 'recovery-hold');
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
