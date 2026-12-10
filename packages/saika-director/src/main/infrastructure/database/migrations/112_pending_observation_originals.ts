// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration112PendingObservationOriginals: Migration = {
  version: 112,
  name: 'pending_observation_originals',
  up(db) {
    db.exec(`
      ALTER TABLE archived_original_conflict_filings RENAME TO archived_result_holds;
      CREATE TABLE pending_observation_originals (
        competition_id TEXT NOT NULL, lane_id TEXT NOT NULL, digest TEXT NOT NULL,
        session_id TEXT, reason TEXT NOT NULL CHECK (reason IN ('UNKNOWN_FORMAT', 'UNREADABLE_RECORD')),
        observed_at TEXT NOT NULL, original BLOB NOT NULL,
        PRIMARY KEY (competition_id, lane_id, digest)
      ) STRICT;
      CREATE TRIGGER preserve_pending_original_update BEFORE UPDATE ON pending_observation_originals
        BEGIN SELECT RAISE(ABORT, 'Pending originals are append-only'); END;
      CREATE TRIGGER preserve_pending_original_delete BEFORE DELETE ON pending_observation_originals
        BEGIN SELECT RAISE(ABORT, 'Pending originals are append-only'); END;
    `);
  },
};
