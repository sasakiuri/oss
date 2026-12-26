// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type { IChampionshipRecordReader } from '@/main/modules/championship';
import type { ResultScope } from '@/shared/ipc/contracts';

import type { EventResultLink, EventResultSubject, IEventResultRows } from '../domain/IEventResultRows';

export class SqliteEventResultRows implements IEventResultRows {
  constructor(
    private readonly db: Database.Database,
    private readonly participants: Pick<IChampionshipRecordReader, 'participantEntriesById'>,
    private readonly teams: {
      hasResults(eventId: string): boolean;
      subjectsForEvent(
        eventId: string,
      ): readonly { id: string; teamId: string; teamName: string; nationCode: string | null; remarks: string }[];
    },
  ) {}

  scopes(eventId: string): ResultScope[] {
    const rows = this.db
      .prepare(
        `SELECT EXISTS(SELECT 1 FROM results WHERE event_id = @eventId) AS qualification,
EXISTS(SELECT 1 FROM final_results WHERE event_id = @eventId) AS final`,
      )
      .get({ eventId }) as { qualification: number; final: number };
    const scopes: ResultScope[] = [];
    if (rows.qualification) scopes.push('QUALIFICATION');
    if (rows.final || this.teams.hasResults(eventId)) scopes.push('FINAL');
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
    const filed = this.db
      .prepare(
        `SELECT r.id AS resultId,r.participant_id AS subjectId,${individualRemarks} AS remarks
 FROM ${individualTable} r WHERE r.event_id=?`,
      )
      .all(eventId) as { resultId: string; subjectId: string; remarks: string }[];
    const entries = this.participants.participantEntriesById(filed.map((row) => row.subjectId));
    const rows: EventResultSubject[] = [];
    for (const row of filed) {
      const participant = entries.get(row.subjectId);
      if (!participant) continue;
      rows.push({
        resultId: row.resultId,
        subjectId: row.subjectId,
        subjectKind: 'INDIVIDUAL',
        officialName: participant.playerName,
        officialFamilyName: participant.familyName,
        startNumber: participant.startNumber,
        issfId: participant.issfId,
        nationCode: participant.nationCode,
        entryStatus: participant.entryStatus,
        remarks: row.remarks,
      });
    }
    if (scope === 'FINAL') {
      for (const team of this.teams.subjectsForEvent(eventId)) {
        rows.push({
          resultId: team.id,
          subjectId: team.teamId,
          subjectKind: 'MIXED_TEAM',
          officialName: team.teamName,
          officialFamilyName: null,
          startNumber: null,
          issfId: null,
          nationCode: team.nationCode,
          entryStatus: 'COMPETING',
          remarks: team.remarks,
        });
      }
    }
    return rows;
  }
}
