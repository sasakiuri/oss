// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on archive directories and custody receipts (archive.mjs protect and protection-status), not on a live ledger.
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { readLocalRecord } from '../../client/office-client.mjs';
import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { publishDirectory, writePrivateJson } from '../../ledger/private-directory.mjs';
import { readVenueStreams } from '../../venue-sync/ranges.mjs';

import { compareStorage, createArchive, inspectArchive } from './archive-snapshot.mjs';

const targetMs = 300_000;
const receiptName = /^\d{13}-[0-9a-f-]{36}$/;

export async function verifyBackupMedia(database, archiveRoot, evidenceFile) {
  const bytes = await readLocalRecord(evidenceFile);
  const record = JSON.parse(/** @type {any} JSON.parse reads the buffer as text. */ (bytes));
  if (
    !record ||
    !['sourcePath', 'archiveRoot', 'sourceMedium', 'archiveMedium', 'verifiedBy', 'basis'].every(
      (key) => typeof record[key] === 'string' && record[key].trim().length > 0,
    ) ||
    record.sourceMedium.trim() === record.archiveMedium.trim() ||
    (await realpath(record.sourcePath)) !== (await realpath(database)) ||
    (await realpath(record.archiveRoot)) !== (await realpath(archiveRoot))
  )
    throw new Error('Separate source and archive media must be documented for these paths.');
  const [source, destination] = await Promise.all([
    stat(database, { bigint: true }),
    stat(archiveRoot, { bigint: true }),
  ]);
  if (
    !source.isFile() ||
    !destination.isDirectory() ||
    !source.dev ||
    !destination.dev ||
    source.dev === destination.dev
  )
    throw new Error('The local source and archive must be on distinguishable mounted filesystems.');
  const { sourceMedium, archiveMedium, verifiedBy, basis } = record;
  return {
    sourcePath: await realpath(database),
    archiveRoot: await realpath(archiveRoot),
    sourceMedium,
    archiveMedium,
    verifiedBy,
    basis,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

export function archivedCoverage(db) {
  const cases = hasTable(db, 'case_receipts')
    ? db
        .prepare(
          `SELECT count(*) AS count,
          (SELECT json_extract(record,'$.receiptNumber') FROM case_receipts ORDER BY rowid LIMIT 1) AS firstReceipt,
          (SELECT json_extract(record,'$.receiptNumber') FROM case_receipts ORDER BY rowid DESC LIMIT 1) AS lastReceipt
          FROM case_receipts`,
        )
        .get()
    : { count: 0, firstReceipt: null, lastReceipt: null };
  return { cases, streams: hasTable(db, 'venue_identities') ? readVenueStreams(db) : [] };
}

/** Read coverage on the verified connection. Metadata and media refusals take precedence. */
async function protectedSnapshot(archive, sha256, database) {
  const { manifest, report } = await inspectArchive(archive, sha256, (db) => {
    try {
      return { coverage: archivedCoverage(db) };
    } catch (error) {
      return { error };
    }
  });
  const comparison = await compareStorage(database, archive, manifest.metadata);
  if (comparison.filesystem !== 'DIFFERENT') throw new Error('Could not verify separate mounted filesystems.');
  if ('error' in report) throw report.error;
  return { manifest, coverage: report.coverage };
}

export async function readProtectionStatus(archiveRoot, receiptDirectory, now = Date.now()) {
  const files = await readdir(receiptDirectory, { withFileTypes: true });
  const entries = files
    .filter((entry) => entry.isDirectory() && receiptName.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  let receipt, latest;
  for (const name of entries) {
    try {
      receipt = JSON.parse(await readFile(join(receiptDirectory, name, 'evidence', 'receipt.json'), 'utf8'));
      latest = name;
      break;
    } catch (error) {
      // A producer can have reserved a destination without publishing its receipt yet.
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!latest) return { state: 'NO_VERIFIED_ARCHIVE', targetMs, recoveryPointAgeMs: null, lastVerified: null };
  const series = JSON.parse(await readFile(join(receiptDirectory, 'series', 'evidence', 'identity.json'), 'utf8'));
  if (
    receipt.format !== 'saika-office-protection-v1' ||
    receipt.id !== latest ||
    !latest.startsWith(receipt.snapshotStartedMs + '-') ||
    series.archiveRoot !== receipt.archiveRoot ||
    series.workspaceId !== receipt.workspaceId ||
    series.meetId !== receipt.meetId ||
    series.sourcePath !== receipt.media?.sourcePath ||
    receipt.archiveRoot !== resolve(archiveRoot) ||
    !Number.isSafeInteger(receipt.snapshotStartedMs) ||
    !Number.isSafeInteger(receipt.confirmedMs) ||
    receipt.confirmedMs < receipt.snapshotStartedMs ||
    !receipt.coverage ||
    !/^[a-f0-9]{64}$/.test(receipt.archiveSha256)
  )
    throw new Error('The retained protection receipt does not identify this backup series.');
  const age = now - receipt.snapshotStartedMs;
  const state =
    now < receipt.confirmedMs ? 'CLOCK_UNCERTAIN' : age > targetMs ? 'RECOVERY_POINT_OVERDUE' : 'WITHIN_TARGET';
  return {
    state,
    targetMs,
    measuredAt: new Date(now).toISOString(),
    recoveryPointAgeMs: state === 'CLOCK_UNCERTAIN' ? null : age,
    lastVerified: receipt,
  };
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
  const { manifest: verified, coverage } = await protectedSnapshot(destination, created.file.sha256, database);
  const receipt = {
    format: 'saika-office-protection-v1',
    id,
    archiveRoot,
    snapshotStartedMs,
    archiveSha256: verified.file.sha256,
    workspaceId: verified.metadata.workspaceId,
    meetId: verified.metadata.meetId,
    coverage,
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
