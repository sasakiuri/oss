// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { readLocalRecord } from './office-client.mjs';
import { readVenueStreams } from './venue-sync/ranges.mjs';

const targetMs = 300_000;
const receiptName = /^\d{13}-[0-9a-f-]{36}$/;

export async function verifyBackupMedia(database, archiveRoot, evidenceFile) {
  const bytes = await readLocalRecord(evidenceFile);
  const record = JSON.parse(bytes);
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

export function archivedCoverage(file) {
  const url = pathToFileURL(file);
  url.search = '?immutable=1&mode=ro';
  const db = new DatabaseSync(url.href, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    const hasTable = (name) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
    const cases = hasTable('case_receipts')
      ? db
          .prepare(
            `SELECT count(*) AS count,
          (SELECT json_extract(record,'$.receiptNumber') FROM case_receipts ORDER BY rowid LIMIT 1) AS firstReceipt,
          (SELECT json_extract(record,'$.receiptNumber') FROM case_receipts ORDER BY rowid DESC LIMIT 1) AS lastReceipt
          FROM case_receipts`,
          )
          .get()
      : { count: 0, firstReceipt: null, lastReceipt: null };
    return { cases, streams: hasTable('venue_identities') ? readVenueStreams(db) : [] };
  } finally {
    db.close();
  }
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
