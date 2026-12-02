// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration106ResultsBookAwards: Migration = {
  version: 106,
  name: 'results_book_awards',
  up(db) {
    db.exec(`
      CREATE TABLE results_book_awards (
        id TEXT PRIMARY KEY NOT NULL,
        book_id TEXT NOT NULL REFERENCES results_book_versions(id),
        record_json TEXT NOT NULL CHECK (json_valid(record_json))
      );
      CREATE INDEX idx_book_awards_book ON results_book_awards(book_id);
      CREATE TRIGGER trg_book_award_no_update BEFORE UPDATE ON results_book_awards
      BEGIN SELECT RAISE(ABORT, 'Award evidence is append-only'); END;
      CREATE TRIGGER trg_book_award_no_delete BEFORE DELETE ON results_book_awards
      BEGIN SELECT RAISE(ABORT, 'Award evidence is append-only'); END;
    `);
  },
};
