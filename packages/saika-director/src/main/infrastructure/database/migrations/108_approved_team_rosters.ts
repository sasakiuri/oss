// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration108ApprovedTeamRosters: Migration = {
  version: 108,
  name: 'approved_team_rosters',
  up(db) {
    db.exec(`
      CREATE TABLE approved_team_rosters (
        request_id TEXT PRIMARY KEY REFERENCES team_roster_requests(case_id),
        event_id TEXT NOT NULL,team_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision>1),decision_id TEXT NOT NULL UNIQUE,
        ruling_json TEXT NOT NULL CHECK(json_valid(ruling_json)),
        UNIQUE(event_id,team_id,revision)
      );
      CREATE TRIGGER retain_approved_team_roster_update BEFORE UPDATE ON approved_team_rosters
      BEGIN SELECT RAISE(ABORT,'Approved team roster filings are immutable'); END;
      CREATE TRIGGER retain_approved_team_roster_delete BEFORE DELETE ON approved_team_rosters
      BEGIN SELECT RAISE(ABORT,'Approved team roster filings are immutable'); END;
    `);
  },
};
