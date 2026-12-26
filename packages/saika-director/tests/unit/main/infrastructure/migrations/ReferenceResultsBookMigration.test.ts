// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { allMigrations } from '@/main/infrastructure/database/migrations';
import { MigrationRunner } from '@/main/infrastructure/database/migrations/MigrationRunner';
import { migratedDatabase, seedChampionship } from '../../../../helpers/database';

describe('previously certified results books', () => {
  it('holds the reference-only edition without making an older edition current or changing its original', () => {
    const db = migratedDatabase(96);
    try {
      const digest = '0'.repeat(64);
      const issue = (meet: string, book: string, version: number, eventType: string) => {
        const content = JSON.stringify({ finalResults: [{ eventType }] });
        db.prepare(
          `INSERT INTO results_book_versions
          (id,championship_id,version_number,source_hash,content_json,findings_json,required_signers_json,created_by,created_at)
          VALUES (?,?,?,?,?,'[]','[]','Clerk','2026-01-01')`,
        ).run(book, meet, version, digest, content);
        db.prepare(
          `INSERT INTO results_book_finalizations (id,book_id,source_hash,statement,official_name,finalized_at)
          VALUES (?,?,?,'Approved','Chair','2026-01-01')`,
        ).run('approval-' + book, book, digest);
        return content;
      };
      for (const id of ['affected', 'other']) {
        seedChampionship(db, { id, name: id, date: '2026-01-01', venue: 'Office' });
      }
      issue('affected', 'previous', 1, 'BR60S');
      const original = issue('affected', 'latest', 2, 'R300_STD60_ELIMINATION');
      issue('other', 'independent', 1, 'BR60S');
      new MigrationRunner(db).run(allMigrations);
      const status = db.prepare(`SELECT current_status, head_publication_id, status_revision
        FROM results_book_reader_status WHERE publication_id=?`);
      expect(status.get('latest')).toEqual({
        current_status: 'REVIEW_REQUIRED',
        head_publication_id: null,
        status_revision: '3',
      });
      expect(status.get('previous')).toMatchObject({ current_status: 'SUPERSEDED', head_publication_id: null });
      expect(status.get('independent')).toMatchObject({ current_status: 'CURRENT', status_revision: '1' });
      expect(db.prepare('SELECT content_json FROM results_book_versions WHERE id=?').pluck().get('latest')).toBe(
        original,
      );
      db.prepare(
        `INSERT INTO results_book_withdrawals
        (book_id,issued_by,reason,evidence_reference,recorded_by,recorded_at)
        VALUES ('latest','Chair','External decision','R-123','Clerk','2026-01-02')`,
      ).run();
      expect(status.get('latest')).toMatchObject({ current_status: 'WITHDRAWN', status_revision: '4' });
    } finally {
      db.close();
    }
  });
});
