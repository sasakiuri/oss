// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration096ResultsBookReservations: Migration = {
  version: 96,
  name: 'results_book_reservations',
  up(db) {
    db.exec(`
      CREATE TABLE results_book_reservations (
        id TEXT PRIMARY KEY NOT NULL,
        championship_id TEXT NOT NULL REFERENCES championships(id) ON DELETE CASCADE,
        version_number INTEGER NOT NULL CHECK (version_number > 0),
        created_by TEXT NOT NULL,
        reserved_at TEXT NOT NULL,
        UNIQUE (championship_id, version_number)
      );
    `);
  },
};
