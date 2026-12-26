// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

/**
 * Runs `sql` for the parent IDs and groups the mapped rows by `parentKey`, keeping the query order.
 * `sql` receives a subquery selecting the requested IDs for its `IN (...)` clause. Every requested ID has an entry,
 * empty when the query returned no row for it.
 */
export function selectGroupedBy<TRow, TValue>(
  db: Database.Database,
  ids: readonly string[],
  sql: (parentIds: string) => string,
  parentKey: (row: TRow) => string,
  map: (row: TRow) => TValue,
): Map<string, TValue[]> {
  const result = new Map(ids.map((id) => [id, [] as TValue[]]));
  if (ids.length === 0) return result;
  // A single parameter keeps large histories within SQLite's bind limit.
  const rows = db.prepare(sql('SELECT value FROM json_each(?)')).all(JSON.stringify(ids)) as TRow[];
  for (const row of rows) result.get(parentKey(row))?.push(map(row));
  return result;
}
