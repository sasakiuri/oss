// SPDX-License-Identifier: MIT
// @ts-check
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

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
