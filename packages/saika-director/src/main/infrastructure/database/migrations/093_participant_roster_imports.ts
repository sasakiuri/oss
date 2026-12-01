// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration093ParticipantRosterImports: Migration = {
  version: 93,
  name: 'participant_roster_imports',
  up(db) {
    db.exec(`
      ALTER TABLE participants ADD COLUMN roster_row_id TEXT;
      CREATE UNIQUE INDEX uq_participant_roster_row ON participants(event_id, roster_row_id)
        WHERE roster_row_id IS NOT NULL;
      CREATE TABLE participant_roster_imports (
        sequence INTEGER PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, recorded_at TEXT NOT NULL,
        rows_json TEXT NOT NULL CHECK(json_valid(rows_json))
      );
      CREATE INDEX idx_participant_roster_import_event ON participant_roster_imports(event_id, sequence);
    `);
  },
};
