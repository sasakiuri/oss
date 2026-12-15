// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';

import type { SavedSource } from '../application/VistaSourceModel';
import type {
  IVistaSourceStore,
  SavedSourceRow,
  VistaParticipantRecord,
  VistaSourceRow,
} from '../application/VistaSourceStore';

type StoredSourceRow = Omit<VistaSourceRow, 'source'> & { source_json: string };

const toSourceRow = ({ source_json, ...row }: StoredSourceRow): VistaSourceRow => ({
  ...row,
  source: JSON.parse(source_json) as SavedSource,
});

export class SqliteVistaSourceStore implements IVistaSourceStore {
  constructor(private readonly db: Database.Database) {}

  transaction(operation: () => void): void {
    this.db.transaction(operation)();
  }

  rows(): VistaSourceRow[] {
    return (this.db.prepare('SELECT * FROM vista_competition_sources ORDER BY rowid').all() as StoredSourceRow[]).map(
      toSourceRow,
    );
  }

  sources(): SavedSourceRow[] {
    return (
      this.db.prepare('SELECT id, source_json FROM vista_competition_sources ORDER BY rowid').all() as {
        id: string;
        source_json: string;
      }[]
    ).map(({ id, source_json }) => ({ id, source: JSON.parse(source_json) as SavedSource }));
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

  upsertSource(id: string, source: SavedSource): void {
    this.db
      .prepare(
        `INSERT INTO vista_competition_sources (id, source_json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET source_json = excluded.source_json`,
      )
      .run(id, JSON.stringify(source));
  }

  saveSnapshot(id: string, snapshotJson: string, revision: number): void {
    this.db
      .prepare('UPDATE vista_competition_sources SET snapshot_json = ?, revision = ? WHERE id = ?')
      .run(snapshotJson, revision, id);
  }

  participant(id: string): VistaParticipantRecord | null {
    return (
      (this.db
        .prepare('SELECT id, event_id, player_name, affiliation, entry_status FROM participants WHERE id = ?')
        .get(id) as VistaParticipantRecord | undefined) ?? null
    );
  }

  eventLabels(eventId: string): { name: string; championship: string } | undefined {
    return this.db
      .prepare(
        `SELECT e.name, c.name championship FROM events e JOIN championships c ON c.id = e.championship_id WHERE e.id = ?`,
      )
      .get(eventId) as { name: string; championship: string } | undefined;
  }

  eventType(eventId: string): { event_type: string } | undefined {
    return this.db.prepare('SELECT event_type FROM events WHERE id = ?').get(eventId) as
      { event_type: string } | undefined;
  }
}
