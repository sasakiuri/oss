// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';

import type { ResultScope } from '@/shared/ipc/contracts';

import type { EventResultLink, EventResultSubject, IEventResultRows } from '../domain/IEventResultRows';

export class SqliteEventResultRows implements IEventResultRows {
  constructor(private readonly db: Database.Database) {}

  scopes(eventId: string): ResultScope[] {
    const scopes: ResultScope[] = [];
    if (this.hasRows('results', eventId)) scopes.push('QUALIFICATION');
    if (this.hasRows('final_results', eventId) || this.hasRows('mixed_team_final_results', eventId)) {
      scopes.push('FINAL');
    }
    return scopes;
  }

  links(eventId: string, scope: ResultScope): EventResultLink[] {
    if (scope === 'FINAL')
      return this.db
        .prepare(
          `SELECT id, participant_id AS participantId, source_competition_id AS sourceCompetitionId,
                  NULL AS sourceLaneId, 1 AS relayNumber FROM final_results WHERE event_id = ?`,
        )
        .all(eventId) as EventResultLink[];
    return this.db
      .prepare(
        `SELECT id, participant_id AS participantId, source_competition_id AS sourceCompetitionId,
                source_lane_id AS sourceLaneId, relay_number AS relayNumber FROM results WHERE event_id = ?`,
      )
      .all(eventId) as EventResultLink[];
  }

  relay(eventId: string, competitionId: string): number | undefined {
    const row = this.db
      .prepare('SELECT relay_number FROM results WHERE event_id = ? AND source_competition_id = ? LIMIT 1')
      .get(eventId, competitionId) as { relay_number: number } | undefined;
    return row?.relay_number;
  }

  subjects(eventId: string, scope: ResultScope): EventResultSubject[] {
    const individualTable = scope === 'FINAL' ? 'final_results' : 'results';
    const individualRemarks = scope === 'FINAL' ? 'r.remarks' : "''";
    const rows = this.db
      .prepare(
        `SELECT r.id AS resultId, r.participant_id AS subjectId, 'INDIVIDUAL' AS subjectKind,
                p.player_name AS officialName, p.family_name AS officialFamilyName,
                p.start_number AS startNumber, p.issf_id AS issfId, p.nation_code AS nationCode,
                p.entry_status AS entryStatus, ${individualRemarks} AS remarks
         FROM ${individualTable} r JOIN participants p ON p.id = r.participant_id
         WHERE r.event_id = ?`,
      )
      .all(eventId) as EventResultSubject[];
    if (scope === 'FINAL') {
      rows.push(
        ...(this.db
          .prepare(
            `SELECT r.id AS resultId, r.team_id AS subjectId, 'MIXED_TEAM' AS subjectKind,
                    r.team_name AS officialName, NULL AS officialFamilyName,
                    NULL AS startNumber, NULL AS issfId, r.nation_code AS nationCode,
                    'COMPETING' AS entryStatus, r.remarks
             FROM mixed_team_final_results r WHERE r.event_id = ?`,
          )
          .all(eventId) as EventResultSubject[]),
      );
    }
    return rows;
  }

  private hasRows(table: 'results' | 'final_results' | 'mixed_team_final_results', eventId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM ${table} WHERE event_id = ? LIMIT 1`).get(eventId));
  }
}
