// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration099ResultsBookReaderStatus: Migration = {
  version: 99,
  name: 'results_book_reader_status',
  up(db) {
    // The Director and enrolled recipients read the same edition, head and revision in one SQLite snapshot.
    db.exec(`
      CREATE VIEW results_book_reader_status AS
      SELECT championship_id, book_id AS publication_id, status AS current_status,
        MAX(CASE WHEN status='CURRENT' THEN book_id END) OVER championship AS head_publication_id,
        CAST((COUNT(*) OVER championship) + (COUNT(*) FILTER (WHERE status='WITHDRAWN') OVER championship) AS TEXT) AS status_revision
      FROM results_book_publication_status
      WINDOW championship AS (PARTITION BY championship_id)
    `);
  },
};
