// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration114RegistrationOriginals: Migration = {
  version: 114,
  name: 'registration_originals',
  up(db) {
    db.exec(`
      ALTER TABLE participant_roster_imports ADD COLUMN source_sha256 TEXT;
      CREATE TABLE registration_originals (
        championship_id TEXT NOT NULL REFERENCES championships(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL, sha256 TEXT NOT NULL, encoding TEXT NOT NULL,
        recorded_at TEXT NOT NULL, content BLOB NOT NULL,
        PRIMARY KEY (championship_id, event_id, sha256, encoding)
      ) STRICT;
    `);
  },
};
