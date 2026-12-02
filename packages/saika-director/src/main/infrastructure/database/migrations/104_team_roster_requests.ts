// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration104TeamRosterRequests: Migration = {
  version: 104,
  name: 'team_roster_requests',
  up(db) {
    db.exec(`
      CREATE TABLE team_roster_requests (
        case_id TEXT PRIMARY KEY REFERENCES adjudication_cases(id),
        event_id TEXT NOT NULL, team_id TEXT NOT NULL, base_revision INTEGER NOT NULL,
        payload_json TEXT NOT NULL CHECK (json_valid(payload_json))
      );
      CREATE TRIGGER team_roster_request_no_update BEFORE UPDATE ON team_roster_requests
      BEGIN SELECT RAISE(ABORT, 'Filed team roster requests are immutable'); END;
      CREATE TRIGGER team_roster_request_no_delete BEFORE DELETE ON team_roster_requests
      BEGIN SELECT RAISE(ABORT, 'Filed team roster requests are immutable'); END;
      CREATE INDEX idx_team_roster_request_event ON team_roster_requests(event_id,team_id);
    `);
  },
};
