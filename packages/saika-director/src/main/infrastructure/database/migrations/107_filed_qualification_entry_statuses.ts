// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration107FiledQualificationEntryStatuses: Migration = {
  version: 107,
  name: 'filed_qualification_entry_statuses',
  up(db) {
    db.exec(`
      CREATE TABLE filed_qualification_entry_statuses (
        event_id TEXT NOT NULL, participant_id TEXT NOT NULL, entry_status TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('FIRST_RESULT','MIGRATED_ROSTER')),
        source_result_id TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY(event_id, participant_id),
        FOREIGN KEY(event_id, participant_id) REFERENCES filed_team_entries(event_id, participant_id) ON DELETE CASCADE
      );
      INSERT INTO filed_qualification_entry_statuses(event_id, participant_id, entry_status, source, source_result_id)
        SELECT f.event_id, f.participant_id, p.entry_status, 'MIGRATED_ROSTER', f.source_result_id
        FROM filed_team_entries f JOIN participants p ON p.event_id=f.event_id AND p.id=f.participant_id;

      CREATE TRIGGER capture_filed_qualification_status AFTER INSERT ON filed_team_entries
      BEGIN
        INSERT INTO filed_qualification_entry_statuses(event_id, participant_id, entry_status, source, source_result_id)
          SELECT NEW.event_id, NEW.participant_id, p.entry_status, 'FIRST_RESULT', NEW.source_result_id
          FROM participants p WHERE p.event_id=NEW.event_id AND p.id=NEW.participant_id;
      END;
      CREATE TRIGGER preserve_filed_qualification_status BEFORE UPDATE ON filed_qualification_entry_statuses
        BEGIN SELECT RAISE(ABORT,'Immutable filed qualification entry status'); END;
    `);
  },
};
