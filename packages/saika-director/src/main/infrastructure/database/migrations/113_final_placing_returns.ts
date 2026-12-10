// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration113FinalPlacingReturns: Migration = {
  version: 113,
  name: 'final_placing_returns',
  up(db) {
    db.exec(`
      CREATE TABLE final_placing_return_branches (
        id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id),
        file_id TEXT NOT NULL UNIQUE REFERENCES evidence_files(id), receipt_id TEXT NOT NULL,
        scoring_revision TEXT NOT NULL, recorded_by TEXT NOT NULL, recorded_at TEXT NOT NULL,
        UNIQUE(event_id, receipt_id)
      ) STRICT;
      ALTER TABLE final_placement_review_entries ADD COLUMN placing_return_id TEXT
        REFERENCES final_placing_return_branches(id);
      CREATE TRIGGER final_placing_returns_no_update BEFORE UPDATE ON final_placing_return_branches
        BEGIN SELECT RAISE(ABORT, 'Filed placing returns are immutable'); END;
      CREATE TRIGGER final_placing_returns_no_delete BEFORE DELETE ON final_placing_return_branches
        BEGIN SELECT RAISE(ABORT, 'Filed placing returns are immutable'); END;
    `);
  },
};
