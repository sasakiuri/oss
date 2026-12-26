// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Reads a closed legacy Director database copy, not a Node ledger.
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

import { digestFile, publishDirectory, writePrivateJson } from '../../ledger/private-directory.mjs';

export function readLegacyProtestRuling(copy, databaseSha256, caseId, entryId) {
  const uri = pathToFileURL(copy);
  uri.searchParams.set('immutable', '1');
  uri.searchParams.set('mode', 'ro');
  const db = new DatabaseSync(uri.href, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    const tables = db
      .prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'")
      .all()
      .map((row) => row.name);
    if (!['schema_meta', 'protest_cases', 'protest_entries'].every((name) => tables.includes(name)))
      throw new Error('Missing legacy Director protest tables.');
    const version = db.prepare("SELECT value FROM schema_meta WHERE key='version'").get()?.value;
    const schemaVersion = Number(version);
    if (
      !Number.isInteger(schemaVersion) ||
      String(schemaVersion) !== version ||
      schemaVersion < 26 ||
      schemaVersion > 108
    )
      throw new Error('Unsupported legacy Director schema version.');
    const ruling = db
      .prepare(
        `
      SELECT c.scope_type AS scopeType, c.scope_id AS scopeId, c.kind AS caseKind,
             c.parent_protest_id AS parentCaseId, c.subject, e.entry_type AS entryType,
             e.statement, e.official_name AS officialName, e.rule_reference AS ruleReference,
             e.occurred_at AS occurredAt, e.recorded_at AS recordedAt
        FROM protest_entries e JOIN protest_cases c ON c.id=e.case_id
       WHERE c.id=? AND e.id=? AND e.entry_type IN ('DECIDED_UPHELD','DECIDED_PARTLY_UPHELD','DECIDED_REJECTED')
    `,
      )
      .get(caseId, entryId);
    if (!ruling) throw new Error('No recorded ruling matches the supplied legacy case and entry.');
    if (
      Object.entries(ruling).some(
        ([key, value]) =>
          typeof value !== 'string' && !(value === null && ['parentCaseId', 'ruleReference'].includes(key)),
      )
    )
      throw new Error('Invalid field in the selected legacy ruling.');
    return {
      format: 'saika-director-legacy-protest-ruling-v1',
      source: { databaseDigest: 'sha256:' + databaseSha256, schemaVersion, caseId, entryId },
      ruling,
    };
  } finally {
    db.close();
  }
}

/**
 * Copies a closed, standalone legacy Director database pinned by its independently recorded SHA-256 and exports
 * the ruling of one protest entry to `destination/report/ruling.json`.
 * @param {string} database
 * @param {string} caseId
 * @param {string} entryId
 * @param {string} destination
 * @param {string} expectedSha256
 */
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
