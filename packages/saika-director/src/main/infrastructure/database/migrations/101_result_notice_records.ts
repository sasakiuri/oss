// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration101ResultNoticeRecords: Migration = {
  version: 101,
  name: 'result_notice_records',
  up(db) {
    db.exec(`
      CREATE VIEW result_notice_editions AS
      SELECT id AS publication_id, event_id, result_scope,
        ROW_NUMBER() OVER (PARTITION BY event_id, result_scope ORDER BY rowid) AS version,
        CASE entry_type WHEN 'PRELIMINARY_PUBLISHED' THEN 'PRELIMINARY_RESULTS' ELSE 'FINAL_RESULTS' END AS purpose,
        json_extract(payload_json, '$.snapshotRevision') AS snapshot_revision,
        COALESCE(json_extract(payload_json, '$.postedAt'), recorded_at) AS published_at
      FROM result_publication_entries WHERE result_scope='QUALIFICATION' AND entry_type IN ('PRELIMINARY_PUBLISHED','OFFICIAL_PUBLISHED')
      UNION ALL
      SELECT id, event_id, 'FINAL', 1, 'FINALS_DECLARATION', snapshot_revision, declared_at FROM final_result_declarations;

      CREATE TABLE result_notice_files (
        sha256 TEXT PRIMARY KEY NOT NULL CHECK(length(sha256)=64), event_id TEXT NOT NULL REFERENCES events(id),
        result_scope TEXT NOT NULL, publication_id TEXT NOT NULL, channel TEXT NOT NULL,
        official_posting INTEGER NOT NULL CHECK(official_posting IN (0,1)), checked_at TEXT NOT NULL, content TEXT NOT NULL
      );
      CREATE TRIGGER trg_result_notice_files_no_update BEFORE UPDATE ON result_notice_files
      BEGIN SELECT RAISE(ABORT,'Result notice files are immutable'); END;
      CREATE TRIGGER trg_result_notice_files_no_delete BEFORE DELETE ON result_notice_files
      BEGIN SELECT RAISE(ABORT,'Result notice files are immutable'); END;

      CREATE TABLE result_notice_records (
        id TEXT PRIMARY KEY NOT NULL, event_id TEXT NOT NULL REFERENCES events(id), result_scope TEXT NOT NULL,
        publication_id TEXT NOT NULL, delivery_id TEXT REFERENCES result_notice_records(id),
        details_json TEXT NOT NULL CHECK(json_valid(details_json)), occurred_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL, recorded_by TEXT NOT NULL, recorder_actor_id TEXT
      );
      CREATE INDEX idx_result_notice_scope ON result_notice_records(event_id, result_scope);
      CREATE TRIGGER trg_result_notice_edition BEFORE INSERT ON result_notice_records
      WHEN NOT EXISTS (SELECT 1 FROM result_notice_editions WHERE publication_id=NEW.publication_id
        AND event_id=NEW.event_id AND result_scope=NEW.result_scope)
      BEGIN SELECT RAISE(ABORT,'Unknown published edition'); END;
      CREATE TRIGGER trg_result_notice_delivery BEFORE INSERT ON result_notice_records
      WHEN NEW.delivery_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM result_notice_records r
        WHERE r.id=NEW.delivery_id AND r.delivery_id IS NULL AND r.event_id=NEW.event_id
          AND r.result_scope=NEW.result_scope AND r.publication_id=NEW.publication_id)
      BEGIN SELECT RAISE(ABORT,'Unknown original delivery'); END;
      CREATE TRIGGER trg_result_notice_no_update BEFORE UPDATE ON result_notice_records
      BEGIN SELECT RAISE(ABORT,'Result notice records are append-only'); END;
      CREATE TRIGGER trg_result_notice_no_delete BEFORE DELETE ON result_notice_records
      BEGIN SELECT RAISE(ABORT,'Result notice records are append-only'); END;
    `);
  },
};
