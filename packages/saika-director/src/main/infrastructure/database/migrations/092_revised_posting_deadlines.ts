// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration092RevisedPostingDeadlines: Migration = {
  version: 92,
  name: 'revised_posting_deadlines',
  up(db) {
    // SQLite needs a table rebuild to extend the journal's entry_type check.
    // Retain append order and reinstate the existing journal and event protections.
    const protections = db
      .prepare(
        `
      SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND (
        (tbl_name = 'result_publication_entries' AND type IN ('index', 'trigger')) OR
        name IN ('trg_protect_result_publication_event_delete', 'trg_protect_result_publication_event_type')
      ) ORDER BY type, name
    `,
      )
      .all() as { sql: string }[];
    db.exec(`
      DROP TRIGGER trg_protect_result_publication_event_delete;
      DROP TRIGGER trg_protect_result_publication_event_type;
      CREATE TABLE result_publication_entries_new (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL REFERENCES events(id),
        result_scope TEXT NOT NULL CHECK (result_scope IN ('QUALIFICATION', 'FINAL')),
        entry_type TEXT NOT NULL CHECK (entry_type IN (
          'PRELIMINARY_PUBLISHED', 'PROTEST_REGISTERED', 'PROTEST_RESOLVED', 'OFFICIAL_PUBLISHED',
          'DEADLINE_RULING_RECORDED'
        )),
        preliminary_id TEXT NOT NULL,
        payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
        recorded_at TEXT NOT NULL
      );
      INSERT INTO result_publication_entries_new (rowid, id, event_id, result_scope, entry_type, preliminary_id, payload_json, recorded_at)
        SELECT rowid, id, event_id, result_scope, entry_type, preliminary_id, payload_json, recorded_at
        FROM result_publication_entries ORDER BY rowid;
      DROP TABLE result_publication_entries;
      ALTER TABLE result_publication_entries_new RENAME TO result_publication_entries;
      CREATE UNIQUE INDEX uq_result_publication_deadline_ruling
        ON result_publication_entries(preliminary_id) WHERE entry_type = 'DEADLINE_RULING_RECORDED';
    `);
    for (const { sql } of protections) db.exec(sql);
  },
};
