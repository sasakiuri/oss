// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type {
  BookAwardRecord,
  BookCorrectionNotice,
  BookTransferEvent,
  ResultsBookExportAttempt,
  ResultsBookPublicationStatus,
  ResultsBookWithdrawal,
} from '@/shared/ipc/contracts';
import type { IResultsBookDistributionRepository } from '../domain/IResultsBookDistributionRepository';
import type { StoredBookAward } from '../domain/ResultsBookDistribution';

export class SqliteResultsBookDistributionRepository implements IResultsBookDistributionRepository {
  constructor(private readonly db: Database.Database) {}

  write<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }

  findPublicationStatus(bookId: string): Omit<ResultsBookPublicationStatus, 'confirmedAt'> | null {
    // Certification and withdrawal are append-only. Both can change the head without changing any PDF bytes.
    const row = this.db
      .prepare(
        `
      SELECT publication_id AS publicationId, current_status AS currentStatus,
        head_publication_id AS headPublicationId, status_revision AS statusRevision
      FROM results_book_reader_status WHERE publication_id = @bookId
        AND championship_id = (SELECT championship_id FROM results_book_versions WHERE id = @bookId)
    `,
      )
      .get({ bookId }) as Omit<ResultsBookPublicationStatus, 'confirmedAt'> | undefined;
    return row ?? null;
  }

  addWithdrawal(bookId: string, withdrawal: ResultsBookWithdrawal): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO results_book_withdrawals
        (book_id, issued_by, reason, evidence_reference, recorded_by, recorder_actor_id, recorded_at)
        VALUES (@bookId, @issuedBy, @reason, @evidenceReference, @recordedBy, @recorderActorId, @recordedAt)
        ON CONFLICT(book_id) DO NOTHING`,
      )
      .run({ bookId, ...withdrawal });
    return result.changes === 1;
  }

  hasWithdrawal(bookId: string, withdrawal: ResultsBookWithdrawal): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM results_book_withdrawals
        WHERE book_id=@bookId AND issued_by=@issuedBy AND reason=@reason AND evidence_reference=@evidenceReference`,
        )
        .get({ bookId, ...withdrawal }),
    );
  }

  award(id: string): StoredBookAward | undefined {
    const row = this.db
      .prepare('SELECT book_id AS bookId,record_json AS record FROM results_book_awards WHERE id=?')
      .get(id) as { bookId: string; record: string } | undefined;
    return row && { bookId: row.bookId, record: JSON.parse(row.record) as BookAwardRecord };
  }

  resultCount(bookId: string, resultId: string): { count: number } | undefined {
    return this.db
      .prepare<[string, string], { count: number }>(
        `
              SELECT COUNT(*) AS count FROM results_book_versions v,
                json_each(v.content_json, '$.finalResults') event, json_each(event.value, '$.results') result
              WHERE v.id=? AND json_extract(result.value, '$.resultId')=?`,
      )
      .get(bookId, resultId);
  }

  laterCertification(bookId: string, revisedBookId: string): { certifiedAt: string } | undefined {
    return this.db
      .prepare(
        `
          SELECT f.finalized_at AS certifiedAt FROM results_book_versions newer
          JOIN results_book_finalizations f ON f.book_id=newer.id
          JOIN results_book_versions original ON original.id=? AND original.championship_id=newer.championship_id
          WHERE newer.id=? AND newer.version_number>original.version_number
        `,
      )
      .get(bookId, revisedBookId) as { certifiedAt: string } | undefined;
  }

  addAward(bookId: string, record: BookAwardRecord): void {
    this.db
      .prepare('INSERT INTO results_book_awards(id,book_id,record_json) VALUES (?,?,?)')
      .run(record.id, bookId, JSON.stringify(record));
  }

  exportAttempt(
    bookId: string,
    exportId: string,
  ): Pick<ResultsBookExportAttempt, 'status' | 'purpose' | 'sha256' | 'startedAt'> | undefined {
    return this.db
      .prepare(
        'SELECT status,purpose,sha256,started_at AS startedAt FROM results_book_exports WHERE book_id=? AND id=?',
      )
      .get(bookId, exportId) as
      Pick<ResultsBookExportAttempt, 'status' | 'purpose' | 'sha256' | 'startedAt'> | undefined;
  }

  transferEvent(id: string): BookTransferEvent | undefined {
    const row = this.db.prepare('SELECT record_json AS record FROM results_book_transfers WHERE id=?').get(id) as
      { record: string } | undefined;
    return row && (JSON.parse(row.record) as BookTransferEvent);
  }

  receipt(transferId: string): { occurredAt: string } | undefined {
    return this.db
      .prepare(
        "SELECT json_extract(record_json,'$.occurredAt') AS occurredAt FROM results_book_transfers WHERE transfer_id=? AND event='RECEIVED'",
      )
      .get(transferId) as { occurredAt: string } | undefined;
  }

  addTransferEvent(record: BookTransferEvent): void {
    this.db
      .prepare('INSERT INTO results_book_transfers(id,export_id,transfer_id,event,record_json) VALUES (?,?,?,?,?)')
      .run(record.id, record.exportId, record.transferId, record.event, JSON.stringify(record));
  }

  addCorrectionNotice(bookId: string, notice: BookCorrectionNotice): boolean {
    const result = this.db
      .prepare(
        `
        INSERT INTO results_book_correction_notices
          (id,book_id,audience,notice_reference,recovery_limits,notified_at,recorded_by,recorder_actor_id,recorded_at)
        VALUES (@id,@bookId,@audience,@noticeReference,@recoveryLimits,@notifiedAt,@recordedBy,@recorderActorId,@recordedAt)
        ON CONFLICT(id) DO NOTHING
      `,
      )
      .run({ bookId, ...notice });
    return result.changes !== 0;
  }

  hasCorrectionNotice(bookId: string, notice: BookCorrectionNotice): boolean {
    return Boolean(
      this.db
        .prepare(
          `
        SELECT 1 FROM results_book_correction_notices WHERE id=@id AND book_id=@bookId AND audience=@audience
          AND notice_reference=@noticeReference AND recovery_limits=@recoveryLimits AND notified_at=@notifiedAt
          AND recorded_by=@recordedBy AND recorder_actor_id IS @recorderActorId
      `,
        )
        .get({ bookId, ...notice }),
    );
  }
}
