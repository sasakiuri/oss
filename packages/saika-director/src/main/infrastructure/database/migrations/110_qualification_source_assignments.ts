// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration110QualificationSourceAssignments: Migration = {
  version: 110,
  name: 'qualification_source_assignments',
  up(db) {
    db.exec(`CREATE TABLE qualification_source_assignments (
      competition_id TEXT NOT NULL, lane_id TEXT NOT NULL, session_id TEXT NOT NULL,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, participant_id TEXT NOT NULL,
      assigned_at TEXT NOT NULL, session_started_at TEXT NOT NULL,
      registered_session_id TEXT CHECK (registered_session_id IS NULL OR registered_session_id = session_id),
      PRIMARY KEY (competition_id, lane_id, session_id)
    )`);
  },
};
