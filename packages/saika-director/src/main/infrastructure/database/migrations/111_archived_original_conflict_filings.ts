// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration111ArchivedOriginalConflictFilings: Migration = {
  version: 111,
  name: 'archived_original_conflict_filings',
  up(db) {
    db.exec(`CREATE TABLE archived_original_conflict_filings (
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, competition_id TEXT NOT NULL,
      participant_id TEXT NOT NULL, subject_id TEXT NOT NULL,
      PRIMARY KEY (event_id, competition_id, participant_id, subject_id)
    )`);
  },
};
