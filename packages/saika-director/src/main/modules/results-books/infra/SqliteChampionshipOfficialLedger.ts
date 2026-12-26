// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type { IChampionshipOfficialLedger } from '../domain/IChampionshipOfficialLedger';
import type { ChampionshipOfficialEntry } from '../domain/ResultsBookModels';
import type { ChampionshipOfficialRole } from '../domain/ResultsBookPolicy';

interface OfficialRow {
  id: string;
  championship_id: string;
  operation: 'APPOINT' | 'REVOKE';
  role: ChampionshipOfficialRole;
  official_name: string;
  official_actor_id: string | null;
  organization: string | null;
  statement: string;
  recorded_by: string;
  recorded_at: string;
  reverses_entry_id: string | null;
}

export class SqliteChampionshipOfficialLedger implements IChampionshipOfficialLedger {
  constructor(private readonly db: Database.Database) {}

  appendOfficialEntry(entry: ChampionshipOfficialEntry): void {
    this.db
      .prepare(
        `INSERT INTO championship_official_entries (
      id, championship_id, operation, role, official_name, organization, statement, recorded_by, recorded_at,
      reverses_entry_id, official_actor_id
    ) VALUES (
      @id, @championshipId, @operation, @role, @officialName, @organization, @statement, @recordedBy, @recordedAt,
      @reversesEntryId, @officialActorId
    )`,
      )
      .run({ ...entry, officialActorId: entry.officialActorId ?? null, recordedAt: entry.recordedAt.toISOString() });
  }

  findOfficialEntries(championshipId: string): ChampionshipOfficialEntry[] {
    return (
      this.db
        .prepare('SELECT * FROM championship_official_entries WHERE championship_id = ? ORDER BY recorded_at, rowid')
        .all(championshipId) as OfficialRow[]
    ).map((row) => ({
      id: row.id,
      championshipId: row.championship_id,
      operation: row.operation,
      role: row.role,
      officialName: row.official_name,
      officialActorId: row.official_actor_id,
      organization: row.organization,
      statement: row.statement,
      recordedBy: row.recorded_by,
      recordedAt: new Date(row.recorded_at),
      reversesEntryId: row.reverses_entry_id,
    }));
  }
}
