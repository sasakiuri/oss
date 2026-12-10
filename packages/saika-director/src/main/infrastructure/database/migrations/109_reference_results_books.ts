// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration109ReferenceResultsBooks: Migration = {
  version: 109,
  name: 'reference_results_books',
  up(db) {
    // Use the event codes in the signed edition, including events since renamed at the venue.
    const hasReferenceResults = `EXISTS (
      SELECT 1 FROM json_each(b.content_json, '$.finalResults') e
      WHERE json_extract(e.value,'$.eventType') IN (
        'R300_3P60','R300_3P60_ELIMINATION','R300_PR60','R300_PR60_ELIMINATION','R300_STD60','R300_STD60_ELIMINATION'
      )
    )`;
    db.exec(`
      CREATE TABLE results_book_reference_editions (
        book_id TEXT PRIMARY KEY NOT NULL REFERENCES results_book_finalizations(book_id)
      );
      INSERT INTO results_book_reference_editions (book_id)
      SELECT b.id FROM results_book_versions b JOIN results_book_finalizations f ON f.book_id=b.id
      WHERE ${hasReferenceResults};
      CREATE TRIGGER trg_results_book_reference_certification BEFORE INSERT ON results_book_finalizations
      WHEN EXISTS (SELECT 1 FROM results_book_versions b WHERE b.id=NEW.book_id AND ${hasReferenceResults})
      BEGIN SELECT RAISE(ABORT, 'Reference-only results cannot be certified'); END;

      DROP VIEW results_book_reader_status;
      DROP VIEW results_book_publication_status;
      CREATE VIEW results_book_publication_status AS
      SELECT b.id AS book_id, b.championship_id, b.version_number,
        CASE WHEN w.book_id IS NOT NULL THEN 'WITHDRAWN'
          WHEN EXISTS (
            SELECT 1 FROM results_book_versions newer JOIN results_book_finalizations nf ON nf.book_id=newer.id
            WHERE newer.championship_id=b.championship_id AND newer.version_number>b.version_number
          ) THEN 'SUPERSEDED'
          WHEN r.book_id IS NOT NULL THEN 'REVIEW_REQUIRED'
          ELSE 'CURRENT' END AS status,
        r.book_id IS NOT NULL AS reference_review
      FROM results_book_versions b JOIN results_book_finalizations f ON f.book_id=b.id
      LEFT JOIN results_book_withdrawals w ON w.book_id=b.id
      LEFT JOIN results_book_reference_editions r ON r.book_id=b.id;
      CREATE VIEW results_book_reader_status AS
      SELECT championship_id, book_id AS publication_id, status AS current_status,
        MAX(CASE WHEN status='CURRENT' THEN book_id END) OVER championship AS head_publication_id,
        CAST(COUNT(*) OVER championship + COUNT(*) FILTER (WHERE status='WITHDRAWN') OVER championship
          + SUM(reference_review) OVER championship AS TEXT) AS status_revision
      FROM results_book_publication_status
      WINDOW championship AS (PARTITION BY championship_id);

      DROP TRIGGER trg_results_book_export_current;
      CREATE TRIGGER trg_results_book_export_current BEFORE INSERT ON results_book_exports
      WHEN NEW.purpose='DISTRIBUTION'
      BEGIN
        SELECT CASE status
          WHEN 'REVIEW_REQUIRED' THEN RAISE(ABORT, 'Reference-only results require review before distribution')
          WHEN 'WITHDRAWN' THEN RAISE(ABORT, 'This Results Book has been withdrawn or superseded')
          WHEN 'SUPERSEDED' THEN RAISE(ABORT, 'This Results Book has been withdrawn or superseded')
        END FROM results_book_publication_status WHERE book_id=NEW.book_id;
      END;
    `);
  },
};
