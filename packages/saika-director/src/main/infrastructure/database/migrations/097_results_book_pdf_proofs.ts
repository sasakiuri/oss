// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration097ResultsBookPdfProofs: Migration = {
  version: 97,
  name: 'results_book_pdf_proofs',
  up(db) {
    db.exec(`
      ALTER TABLE results_book_exports RENAME TO results_book_exports_v95;
      DROP INDEX idx_results_book_exports_book;
      CREATE TABLE results_book_exports (
        id TEXT PRIMARY KEY NOT NULL,
        book_id TEXT NOT NULL REFERENCES results_book_versions(id),
        format TEXT NOT NULL CHECK (format IN ('HTML', 'PDF', 'JSON')),
        purpose TEXT NOT NULL CHECK (purpose IN ('REVIEW','DISTRIBUTION')),
        started_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'UNCONFIRMED' CHECK (status IN ('UNCONFIRMED', 'FAILED', 'SUCCEEDED', 'CANCELLED')),
        error TEXT,
        sha256 TEXT,
        CHECK ((status = 'FAILED') = (error IS NOT NULL)),
        CHECK ((status = 'SUCCEEDED') = (sha256 IS NOT NULL)),
        CHECK (sha256 IS NULL OR length(sha256) = 64)
      );
      CREATE INDEX idx_results_book_exports_book ON results_book_exports(book_id);
      INSERT INTO results_book_exports (id, book_id, format, purpose, started_at, status, error, sha256)
      SELECT id, book_id, format, 'DISTRIBUTION', started_at, status, error, sha256 FROM results_book_exports_v95 ORDER BY rowid;
      DROP TABLE results_book_exports_v95;
      CREATE TRIGGER trg_results_book_distribution_certified BEFORE INSERT ON results_book_exports
      WHEN NEW.purpose = 'DISTRIBUTION' AND NOT EXISTS (SELECT 1 FROM results_book_finalizations WHERE book_id = NEW.book_id)
      BEGIN SELECT RAISE(ABORT, 'A certified Results Book is required'); END;
      CREATE TABLE results_book_pdf_proofs (
        book_id TEXT PRIMARY KEY NOT NULL REFERENCES results_book_versions(id),
        sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
        renderer_digest TEXT NOT NULL CHECK (length(renderer_digest) = 64),
        pdf BLOB NOT NULL CHECK (length(pdf) > 0),
        official_name TEXT NOT NULL,
        statement TEXT NOT NULL,
        prepared_at TEXT NOT NULL,
        review_saved_at TEXT
      );
      CREATE TRIGGER trg_results_book_pdf_no_change BEFORE UPDATE OF book_id, sha256, renderer_digest, pdf, official_name, statement, prepared_at ON results_book_pdf_proofs
      BEGIN SELECT RAISE(ABORT, 'Immutable PDF proof'); END;
      CREATE TRIGGER trg_results_book_pdf_no_delete BEFORE DELETE ON results_book_pdf_proofs
      BEGIN SELECT RAISE(ABORT, 'Immutable PDF proof'); END;
      ALTER TABLE results_book_finalizations ADD COLUMN pdf_sha256 TEXT;
      CREATE TRIGGER trg_results_book_certified_pdf BEFORE INSERT ON results_book_finalizations
      WHEN NOT EXISTS (
        SELECT 1 FROM results_book_pdf_proofs WHERE book_id = NEW.book_id AND sha256 = NEW.pdf_sha256
          AND review_saved_at IS NOT NULL AND official_name = NEW.official_name AND statement = NEW.statement
      ) BEGIN SELECT RAISE(ABORT, 'PDF proof does not match certification'); END;
    `);
  },
};
