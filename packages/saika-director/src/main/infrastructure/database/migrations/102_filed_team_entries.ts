// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration102FiledTeamEntries: Migration = {
  version: 102,
  name: 'filed_team_entries',
  up(db) {
    db.exec(`
      CREATE TABLE filed_team_entries (
        event_id TEXT NOT NULL, participant_id TEXT NOT NULL,
        team_id TEXT, team_name TEXT, nation_code TEXT, gender TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('FIRST_RESULT','MIGRATED_ROSTER')),
        source_result_id TEXT NOT NULL,
        PRIMARY KEY (event_id, participant_id),
        FOREIGN KEY (event_id, participant_id) REFERENCES participants(event_id, id) ON DELETE CASCADE
      );
      INSERT INTO filed_team_entries
        (event_id, participant_id, team_id, team_name, nation_code, gender, source, source_result_id)
      SELECT r.event_id, r.participant_id, p.team_id, p.team_name, p.nation_code, p.gender, 'MIGRATED_ROSTER', r.id
      FROM results r JOIN participants p ON p.event_id = r.event_id AND p.id = r.participant_id;

      CREATE TRIGGER capture_filed_team_entry AFTER INSERT ON results
      WHEN NOT EXISTS (SELECT 1 FROM filed_team_entries WHERE event_id = NEW.event_id AND participant_id = NEW.participant_id)
      BEGIN
        INSERT INTO filed_team_entries
          (event_id, participant_id, team_id, team_name, nation_code, gender, source, source_result_id)
        SELECT event_id, id, team_id, team_name, nation_code, gender, 'FIRST_RESULT', NEW.id
        FROM participants WHERE event_id = NEW.event_id AND id = NEW.participant_id;
      END;
    `);
  },
};
