// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import { CaseScopeLink, type CaseScopeType, serializeCaseScopeLink } from '@/main/domain/caseScope';
import { selectGroupedBy } from './selectGroupedBy';

type ScopeTable = 'range_interruption_scope_links' | 'target_examination_scope_links';

interface ScopeRow {
  id: string;
  case_id: string;
  scope_type: CaseScopeType;
  scope_id: string;
  linked_by: string;
  note: string | null;
  linked_at: string;
}

export function insertCaseScope(db: Database.Database, table: ScopeTable, scope: CaseScopeLink): void {
  db.prepare(
    `INSERT INTO ${table} (
           id, case_id, scope_type, scope_id, linked_by, note, linked_at
         ) VALUES (
           @id, @caseId, @scopeType, @scopeId, @linkedBy, @note, @linkedAt
         )`,
  ).run(serializeCaseScopeLink(scope));
}

export function readCaseScopes(
  db: Database.Database,
  table: ScopeTable,
  caseIds: readonly string[],
): Map<string, CaseScopeLink[]> {
  return selectGroupedBy(
    db,
    caseIds,
    (placeholders) =>
      `SELECT * FROM ${table}
         WHERE case_id IN (${placeholders})
         ORDER BY linked_at, rowid`,
    (row: ScopeRow) => row.case_id,
    toScope,
  );
}

function toScope(row: ScopeRow): CaseScopeLink {
  return CaseScopeLink.reconstruct({
    id: row.id,
    caseId: row.case_id,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    linkedBy: row.linked_by,
    note: row.note,
    linkedAt: new Date(row.linked_at),
  });
}
