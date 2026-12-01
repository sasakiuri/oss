// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration095ResultsBookExports: Migration = {
  version: 95,
  name: 'results_book_exports',
  up(db) {
    db.exec(`
      CREATE TABLE results_book_exports (
        id TEXT PRIMARY KEY NOT NULL,
        book_id TEXT NOT NULL REFERENCES results_book_finalizations(book_id),
        format TEXT NOT NULL CHECK (format IN ('HTML', 'PDF', 'JSON')),
        started_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'UNCONFIRMED' CHECK (status IN ('UNCONFIRMED', 'FAILED', 'SUCCEEDED', 'CANCELLED')),
        error TEXT,
        sha256 TEXT,
        CHECK ((status = 'FAILED') = (error IS NOT NULL)),
        CHECK ((status = 'SUCCEEDED') = (sha256 IS NOT NULL)),
        CHECK (sha256 IS NULL OR length(sha256) = 64)
      );
      CREATE INDEX idx_results_book_exports_book ON results_book_exports(book_id);
    `);
  },
};
