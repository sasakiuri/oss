// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';
import type { FiledTeamEntry, IFiledTeamEntrySource } from '../application/TeamResultPorts';

export class SqliteFiledTeamEntries implements IFiledTeamEntrySource {
  constructor(private readonly db: Database.Database) {}

  findByEventId(eventId: string): ReadonlyMap<string, FiledTeamEntry> {
    const rows = this.db
      .prepare<[string], FiledTeamEntry & { participantId: string }>(
        `
      SELECT participant_id AS participantId, team_id AS teamId, team_name AS teamName,
        nation_code AS nationCode, gender, source
      FROM filed_team_entries WHERE event_id = ?
    `,
      )
      .all(eventId);
    return new Map(rows.map((row) => [row.participantId, row]));
  }
}
