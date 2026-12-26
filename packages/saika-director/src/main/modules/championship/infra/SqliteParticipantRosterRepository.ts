// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type { RosterHistory, RosterReviewRow } from '@/shared/ipc/contracts';

import type { IParticipantRosterRepository } from '../domain/IParticipantRosterRepository';
import type { Participant } from '../domain/Participant';
import { SqliteParticipantRepository } from './SqliteParticipantRepository';

export class SqliteParticipantRosterRepository implements IParticipantRosterRepository {
  private readonly participantRows: SqliteParticipantRepository;

  constructor(private readonly db: Database.Database) {
    this.participantRows = new SqliteParticipantRepository(db);
  }

  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  eventExists(eventId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM events WHERE id=?').get(eventId));
  }

  participants(eventId: string): Participant[] {
    return this.participantRows.findByEventId(eventId);
  }

  bindings(eventId: string): { id: string; roster_row_id: string }[] {
    return this.db
      .prepare('SELECT id, roster_row_id FROM participants WHERE event_id=? AND roster_row_id IS NOT NULL')
      .all(eventId) as { id: string; roster_row_id: string }[];
  }

  lastImportSequence(eventId: string): number | null {
    const last = this.db
      .prepare('SELECT MAX(sequence) AS sequence FROM participant_roster_imports WHERE event_id=?')
      .get(eventId) as { sequence: number | null };
    return last.sequence;
  }

  hasOriginal(eventId: string, sha256: string, encoding: string): boolean {
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM registration_originals WHERE event_id=? AND sha256=? AND encoding=?')
        .get(eventId, sha256, encoding),
    );
  }

  saveOriginal(eventId: string, file: { bytes: Buffer; encoding: string; sha256: string }, recordedAt: string): void {
    this.db
      .prepare(
        `
          INSERT INTO registration_originals(championship_id,event_id,sha256,encoding,recorded_at,content)
          SELECT championship_id,id,?,?,?,? FROM events WHERE id=?
          ON CONFLICT(championship_id,event_id,sha256,encoding) DO NOTHING
        `,
      )
      .run(file.sha256, file.encoding, recordedAt, file.bytes, eventId);
  }

  saveParticipants(participants: readonly Participant[]): void {
    this.participantRows.saveAll([...participants]);
  }

  bindRow(externalRowId: string, eventId: string, participantId: string): void {
    this.db
      .prepare('UPDATE participants SET roster_row_id=? WHERE event_id=? AND id=? AND roster_row_id IS NULL')
      .run(externalRowId, eventId, participantId);
  }

  addImport(eventId: string, recordedAt: string, rowsJson: string, sourceSha256: string | null): void {
    this.db
      .prepare('INSERT INTO participant_roster_imports(event_id,recorded_at,rows_json,source_sha256) VALUES(?,?,?,?)')
      .run(eventId, recordedAt, rowsJson, sourceSha256);
  }

  history(eventId: string): RosterHistory {
    const rows = this.db
      .prepare('SELECT recorded_at, rows_json FROM participant_roster_imports WHERE event_id=? ORDER BY sequence DESC')
      .all(eventId) as { recorded_at: string; rows_json: string }[];
    return {
      imports: rows.map((row) => ({
        recordedAt: row.recorded_at,
        rows: JSON.parse(row.rows_json) as RosterReviewRow[],
      })),
    };
  }
}
