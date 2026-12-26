// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import type { FiledRosterRequest, FiledRosterRuling } from '@/shared/ipc/contracts/teamRosterRequest.schema';

import type { ApprovedTeamRoster, ITeamRosterRequestRepository } from '../domain/ITeamRosterRequestRepository';

export class SqliteTeamRosterRequestRepository implements ITeamRosterRequestRepository {
  constructor(private readonly db: Database.Database) {}

  read<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  transaction<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }

  findByCaseIds(caseIds: readonly string[]): Map<string, FiledRosterRequest> {
    const rows = this.db
      .prepare<[string], { case_id: string; payload_json: string }>(
        'SELECT case_id,payload_json FROM team_roster_requests WHERE case_id IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify(caseIds));
    return new Map(rows.map((row) => [row.case_id, JSON.parse(row.payload_json) as FiledRosterRequest]));
  }

  saveRequest(caseId: string, filed: FiledRosterRequest): void {
    this.db
      .prepare(
        'INSERT INTO team_roster_requests(case_id,event_id,team_id,base_revision,payload_json) VALUES(?,?,?,?,?)',
      )
      .run(caseId, filed.basis.eventId, filed.basis.teamId, filed.basis.revision, JSON.stringify(filed));
  }

  findRuling(requestId: string): FiledRosterRuling | undefined {
    const row = this.db
      .prepare<[string], { ruling_json: string }>('SELECT ruling_json FROM approved_team_rosters WHERE request_id=?')
      .get(requestId);
    return row && (JSON.parse(row.ruling_json) as FiledRosterRuling);
  }

  latestApproved(eventId: string, teamId: string): ApprovedTeamRoster | undefined {
    const row = this.db
      .prepare<[string, string], { revision: number; ruling_json: string; payload_json: string }>(
        `
      SELECT a.revision,a.ruling_json,r.payload_json FROM approved_team_rosters a
      JOIN team_roster_requests r ON r.case_id=a.request_id WHERE a.event_id=? AND a.team_id=? ORDER BY a.revision DESC LIMIT 1
    `,
      )
      .get(eventId, teamId);
    return (
      row && {
        revision: row.revision,
        request: JSON.parse(row.payload_json) as FiledRosterRequest,
        ruling: JSON.parse(row.ruling_json) as FiledRosterRuling,
      }
    );
  }

  saveRuling(ruling: FiledRosterRuling, revision: number): void {
    this.db
      .prepare(
        'INSERT INTO approved_team_rosters(request_id,event_id,team_id,revision,decision_id,ruling_json) VALUES(?,?,?,?,?,?)',
      )
      .run(ruling.requestId, ruling.eventId, ruling.teamId, revision, ruling.decisionId, JSON.stringify(ruling));
  }
}
