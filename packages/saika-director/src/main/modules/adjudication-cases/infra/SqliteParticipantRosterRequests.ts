// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type { IParticipantRosterRequests, ParticipantRosterRequest } from '../domain/ITeamRosterRequestRepository';

export class SqliteParticipantRosterRequests implements IParticipantRosterRequests {
  constructor(private readonly db: Database.Database) {}

  touching(
    eventId: string,
    participantId: string,
    subjectKind: 'INDIVIDUAL' | 'MIXED_TEAM',
  ): ParticipantRosterRequest[] {
    const requests = this.db
      .prepare<
        [string, string, string, string, string],
        Omit<ParticipantRosterRequest, 'previouslyListed' | 'proposed'> & {
          previouslyListed: number;
          proposed: number;
        }
      >(
        `
    SELECT t.case_id AS caseId,t.team_id AS teamId,t.base_revision AS rosterRevision,
      t.payload_json->>'$.request.expectedDigest' AS rosterDigest,t.payload_json->>'$.request.receivedAt' AS receivedAt,
      EXISTS(SELECT 1 FROM json_each(t.payload_json,'$.basis.filed') m WHERE m.value->>'$.participantId'=?) AS previouslyListed,
      EXISTS(SELECT 1 FROM json_each(t.payload_json,'$.basis.proposed') m WHERE m.value->>'$.participantId'=?) AS proposed
    FROM team_roster_requests t WHERE t.event_id=? AND (previouslyListed OR proposed OR (?='MIXED_TEAM' AND t.team_id=?)) ORDER BY t.rowid`,
      )
      .all(participantId, participantId, eventId, subjectKind, participantId);
    return requests.map((r) => ({
      ...r,
      previouslyListed: !!r.previouslyListed,
      proposed: !!r.proposed,
    }));
  }
}
