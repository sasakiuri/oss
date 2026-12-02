// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration100ResultsBookDisclosure: Migration = {
  version: 100,
  name: 'results_book_disclosure',
  up(db) {
    db.exec(`
      ALTER TABLE results_book_pdf_proofs ADD COLUMN public_projection INTEGER NOT NULL DEFAULT 0
        CHECK (public_projection IN (0, 1));
      CREATE TRIGGER trg_results_book_pdf_projection_no_change BEFORE UPDATE OF public_projection ON results_book_pdf_proofs
      BEGIN SELECT RAISE(ABORT, 'Immutable PDF proof'); END;
      CREATE TABLE results_book_correction_notices (
        id TEXT PRIMARY KEY NOT NULL,
        book_id TEXT NOT NULL REFERENCES results_book_withdrawals(book_id),
        audience TEXT NOT NULL, notice_reference TEXT NOT NULL, recovery_limits TEXT NOT NULL,
        notified_at TEXT NOT NULL, recorded_by TEXT NOT NULL, recorder_actor_id TEXT, recorded_at TEXT NOT NULL
      );
      CREATE INDEX idx_results_book_correction_notices_book ON results_book_correction_notices(book_id);
      CREATE TRIGGER trg_results_book_correction_notices_no_update BEFORE UPDATE ON results_book_correction_notices
      BEGIN SELECT RAISE(ABORT, 'Correction notices are append-only'); END;
      CREATE TRIGGER trg_results_book_correction_notices_no_delete BEFORE DELETE ON results_book_correction_notices
      BEGIN SELECT RAISE(ABORT, 'Correction notices are append-only'); END;
    `);
  },
};
