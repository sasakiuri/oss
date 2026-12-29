// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type { SavedSource } from '../application/VistaSourceModel';
import type { IVistaSourceStore, SavedSourceRow, VistaSourceRow } from '../application/VistaSourceStore';

type StoredSourceRow = Omit<VistaSourceRow, 'source'> & { source_json: string };

const toSourceRow = ({ source_json, ...row }: StoredSourceRow): VistaSourceRow => ({
  ...row,
  source: JSON.parse(source_json) as SavedSource,
});

export class SqliteVistaSourceStore implements IVistaSourceStore {
  constructor(private readonly db: Database.Database) {}

  transaction<T>(operation: () => T): T {
    return this.db.transaction(operation)();
  }

  sources(): SavedSourceRow[] {
    return (
      this.db.prepare('SELECT id, source_json FROM vista_competition_sources ORDER BY rowid').all() as {
        id: string;
        source_json: string;
      }[]
    ).map(({ id, source_json }) => ({ id, source: JSON.parse(source_json) as SavedSource }));
  }

  snapshotJson(ids: readonly string[]): Map<string, string | null> {
    if (ids.length === 0) return new Map();
    const rows = this.db
      .prepare<[string], [string, string | null]>(
        'SELECT id, snapshot_json FROM vista_competition_sources WHERE id IN (SELECT value FROM json_each(?))',
      )
      .raw()
      .all(JSON.stringify(ids));
    return new Map(rows);
  }

  row(id: string): VistaSourceRow | null {
    const row = this.db.prepare('SELECT * FROM vista_competition_sources WHERE id = ?').get(id) as
      StoredSourceRow | undefined;
    return row ? toSourceRow(row) : null;
  }

  saveSource(id: string, source: SavedSource): void {
    this.db
      .prepare('UPDATE vista_competition_sources SET source_json = ? WHERE id = ?')
      .run(JSON.stringify(source), id);
  }

  upsertSource(id: string, source: SavedSource, previous?: SavedSource | null): boolean {
    const json = JSON.stringify(source);
    if (previous && json === JSON.stringify(previous)) return false;
    this.db
      .prepare(
        `INSERT INTO vista_competition_sources (id, source_json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET source_json = excluded.source_json`,
      )
      .run(id, json);
    return true;
  }

  saveSnapshot(id: string, snapshotJson: string, revision: number): void {
    this.db
      .prepare('UPDATE vista_competition_sources SET snapshot_json = ?, revision = ? WHERE id = ?')
      .run(snapshotJson, revision, id);
  }
}
