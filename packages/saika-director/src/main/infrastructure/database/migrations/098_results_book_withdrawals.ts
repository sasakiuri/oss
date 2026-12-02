// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration098ResultsBookWithdrawals: Migration = {
  version: 98,
  name: 'results_book_withdrawals',
  up(db) {
    db.exec(`
      CREATE TABLE results_book_withdrawals (
        book_id TEXT PRIMARY KEY NOT NULL REFERENCES results_book_finalizations(book_id),
        issued_by TEXT NOT NULL, reason TEXT NOT NULL, evidence_reference TEXT NOT NULL,
        recorded_by TEXT NOT NULL, recorder_actor_id TEXT, recorded_at TEXT NOT NULL
      );
      CREATE TRIGGER trg_results_book_withdrawals_no_update BEFORE UPDATE ON results_book_withdrawals
      BEGIN SELECT RAISE(ABORT, 'Results Book withdrawals are append-only'); END;
      CREATE TRIGGER trg_results_book_withdrawals_no_delete BEFORE DELETE ON results_book_withdrawals
      BEGIN SELECT RAISE(ABORT, 'Results Book withdrawals are append-only'); END;
      ALTER TABLE results_book_exports RENAME TO results_book_exports_v97;
      DROP INDEX idx_results_book_exports_book;
      DROP TRIGGER trg_results_book_distribution_certified;
      CREATE TABLE results_book_exports (
        id TEXT PRIMARY KEY NOT NULL,
        book_id TEXT NOT NULL REFERENCES results_book_versions(id),
        format TEXT NOT NULL CHECK (format IN ('HTML','PDF','JSON')),
        purpose TEXT NOT NULL CHECK (purpose IN ('REVIEW','DISTRIBUTION','ARCHIVE')),
        started_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'UNCONFIRMED' CHECK (status IN ('UNCONFIRMED','FAILED','SUCCEEDED','CANCELLED')),
        error TEXT, sha256 TEXT,
        CHECK ((status = 'FAILED') = (error IS NOT NULL)),
        CHECK ((status = 'SUCCEEDED') = (sha256 IS NOT NULL)),
        CHECK (sha256 IS NULL OR length(sha256) = 64)
      );
      INSERT INTO results_book_exports (id,book_id,format,purpose,started_at,status,error,sha256)
      SELECT id,book_id,format,purpose,started_at,status,error,sha256 FROM results_book_exports_v97 ORDER BY rowid;
      DROP TABLE results_book_exports_v97;
      CREATE INDEX idx_results_book_exports_book ON results_book_exports(book_id);

      CREATE VIEW results_book_publication_status AS
      SELECT b.id AS book_id, b.championship_id, b.version_number,
        CASE WHEN w.book_id IS NOT NULL THEN 'WITHDRAWN'
          WHEN EXISTS (
            SELECT 1 FROM results_book_versions newer JOIN results_book_finalizations nf ON nf.book_id = newer.id
            WHERE newer.championship_id = b.championship_id AND newer.version_number > b.version_number
          ) THEN 'SUPERSEDED'
          ELSE 'CURRENT' END AS status
      FROM results_book_versions b JOIN results_book_finalizations f ON f.book_id = b.id
      LEFT JOIN results_book_withdrawals w ON w.book_id = b.id;

      CREATE TRIGGER trg_results_book_export_certified BEFORE INSERT ON results_book_exports
      WHEN NEW.purpose IN ('ARCHIVE','DISTRIBUTION') AND NOT EXISTS (SELECT 1 FROM results_book_finalizations WHERE book_id=NEW.book_id)
      BEGIN SELECT RAISE(ABORT, 'A certified Results Book is required'); END;
      CREATE TRIGGER trg_results_book_export_current BEFORE INSERT ON results_book_exports
      WHEN NEW.purpose = 'DISTRIBUTION' AND EXISTS (SELECT 1 FROM results_book_publication_status WHERE book_id=NEW.book_id AND status != 'CURRENT')
      BEGIN SELECT RAISE(ABORT, 'This Results Book has been withdrawn or superseded'); END;
    `);
  },
};
