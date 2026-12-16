// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

/** Reviewed software inventory originals, addressed by the SHA-256 of their UTF-8 bytes (at most 1 MiB). */
export const migration022: Migration = {
  version: 22,
  name: 'software_inventory_originals',
  up(db) {
    db.exec(`
      CREATE TABLE software_inventory_originals (
        sha256 TEXT PRIMARY KEY CHECK(length(sha256) = 64),
        original BLOB NOT NULL CHECK(length(original) <= 1048576),
        filed_at TEXT NOT NULL
      );
    `);
  },
};
