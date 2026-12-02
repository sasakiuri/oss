import type { BookAwardReviewInput } from '@/shared/ipc/contracts/bookAwardReview.schema';
import { readBookAwardReview } from './readBookAwardReview';
import { isDeepStrictEqual } from 'node:util';
import type Database from 'better-sqlite3';

import { BookDistributionStopped } from '../application/IResultsBookDocumentExporter';
import { selectGroupedBy } from '@/main/infrastructure/database/selectGroupedBy';
import type {
  BookAwardRecord,
  BookCorrectionNotice,
  BookTransferEvent,
  ResultsBookExportAttempt,
  ResultsBookWithdrawal,
  ResultsBookPublicationStatus,
} from '@/shared/ipc/contracts';
import type { IResultsBookRepository, ResultsBookExportOutcome } from '../domain/IResultsBookRepository';
import type {
  ChampionshipOfficialEntry,
  RecordClaim,
  RecordClaimEntry,
  ResultsBookFinalization,
  ResultsBookSignature,
  ResultsBookPdfProof,
  ResultsBookSummary,
  ResultsBookVersion,
} from '../domain/ResultsBookModels';
import type { ChampionshipOfficialRole, RecordCode, RecordResultBasis } from '../domain/ResultsBookPolicy';

interface OfficialRow {
  id: string;
  championship_id: string;
  operation: 'APPOINT' | 'REVOKE';
  role: ChampionshipOfficialRole;
  official_name: string;
  official_actor_id: string | null;
  organization: string | null;
  statement: string;
  recorded_by: string;
  recorded_at: string;
  reverses_entry_id: string | null;
}
interface ClaimRow {
  id: string;
  championship_id: string;
  source_json: string;
  record_code: RecordCode;
  result_basis: RecordResultBasis;
  benchmark_score_x10: number;
  rule_reference: string;
  claimed_by: string;
  achieved_at: string;
  created_at: string;
}
interface ClaimEntryRow {
  id: string;
  claim_id: string;
  entry_type: RecordClaimEntry['type'];
  statement: string;
  official_name: string;
  appointment_id: string | null;
  reference: string | null;
  recorded_at: string;
}
interface BookRow {
  id: string;
  championship_id: string;
  version_number: number;
  source_hash: string;
  content_json: string;
  findings_json: string;
  required_signers_json: string;
  created_by: string;
  created_at: string;
}
interface SignatureRow {
  id: string;
  book_id: string;
  appointment_id: string;
  role: ChampionshipOfficialRole;
  official_name: string;
  statement: string;
  signed_at: string;
  signing_evidence_json: string | null;
}
interface FinalizationRow {
  id: string;
  book_id: string;
  source_hash: string;
  statement: string;
  official_name: string;
  finalized_at: string;
  pdf_sha256: string | null;
}

export class SqliteResultsBookRepository implements IResultsBookRepository {
  constructor(private readonly db: Database.Database) {}

  appendOfficialEntry(entry: ChampionshipOfficialEntry): void {
    this.db
      .prepare(
        `INSERT INTO championship_official_entries (
      id, championship_id, operation, role, official_name, organization, statement, recorded_by, recorded_at,
      reverses_entry_id, official_actor_id
    ) VALUES (
      @id, @championshipId, @operation, @role, @officialName, @organization, @statement, @recordedBy, @recordedAt,
      @reversesEntryId, @officialActorId
    )`,
      )
      .run({ ...entry, officialActorId: entry.officialActorId ?? null, recordedAt: entry.recordedAt.toISOString() });
  }

  findOfficialEntries(championshipId: string): ChampionshipOfficialEntry[] {
    return (
      this.db
        .prepare('SELECT * FROM championship_official_entries WHERE championship_id = ? ORDER BY recorded_at, rowid')
        .all(championshipId) as OfficialRow[]
    ).map((row) => ({
      id: row.id,
      championshipId: row.championship_id,
      operation: row.operation,
      role: row.role,
      officialName: row.official_name,
      officialActorId: row.official_actor_id,
      organization: row.organization,
      statement: row.statement,
      recordedBy: row.recorded_by,
      recordedAt: new Date(row.recorded_at),
      reversesEntryId: row.reverses_entry_id,
    }));
  }

  appendRecordClaim(claim: RecordClaim): void {
    this.db
      .prepare(
        `INSERT INTO record_claims (
      id, championship_id, event_id, result_id, result_scope, source_json, record_code, result_basis,
      benchmark_score_x10, rule_reference, claimed_by, achieved_at, created_at
    ) VALUES (
      @id, @championshipId, @eventId, @resultId, @resultScope, @sourceJson, @code, @resultBasis,
      @benchmarkScoreX10, @ruleReference, @claimedBy, @achievedAt, @createdAt
    )`,
      )
      .run({
        id: claim.id,
        championshipId: claim.championshipId,
        eventId: claim.source.eventId,
        resultId: claim.source.resultId,
        resultScope: claim.source.resultScope,
        sourceJson: JSON.stringify(claim.source),
        code: claim.code,
        resultBasis: claim.resultBasis,
        benchmarkScoreX10: claim.benchmarkScoreX10,
        ruleReference: claim.ruleReference,
        claimedBy: claim.claimedBy,
        achievedAt: claim.achievedAt.toISOString(),
        createdAt: claim.createdAt.toISOString(),
      });
  }

  appendRecordClaimEntry(entry: RecordClaimEntry): void {
    this.db
      .prepare(
        `INSERT INTO record_claim_entries (
      id, claim_id, entry_type, statement, official_name, appointment_id, reference, recorded_at
    ) VALUES (
      @id, @claimId, @type, @statement, @officialName, @appointmentId, @reference, @recordedAt
    )`,
      )
      .run({ ...entry, recordedAt: entry.recordedAt.toISOString() });
  }

  findRecordClaims(championshipId: string): RecordClaim[] {
    return (
      this.db
        .prepare('SELECT * FROM record_claims WHERE championship_id = ? ORDER BY achieved_at, rowid')
        .all(championshipId) as ClaimRow[]
    ).map(toClaim);
  }

  findRecordClaimById(claimId: string): RecordClaim | null {
    const row = this.db.prepare('SELECT * FROM record_claims WHERE id = ?').get(claimId) as ClaimRow | undefined;
    return row ? toClaim(row) : null;
  }

  findRecordClaimEntries(claimIds: readonly string[]): Map<string, RecordClaimEntry[]> {
    return selectGroupedBy(
      this.db,
      claimIds,
      (placeholders) =>
        `SELECT * FROM record_claim_entries WHERE claim_id IN (${placeholders}) ORDER BY recorded_at, rowid`,
      (row: ClaimEntryRow) => row.claim_id,
      toClaimEntry,
    );
  }

  reserveBook(id: string, championshipId: string, createdBy: string, reservedAt: Date): void {
    this.db
      .prepare(
        `
      INSERT INTO results_book_reservations (id, championship_id, version_number, created_by, reserved_at)
      VALUES (@id, @championshipId, 1 + max(
        COALESCE((SELECT MAX(version_number) FROM results_book_versions WHERE championship_id = @championshipId), 0),
        COALESCE((SELECT MAX(version_number) FROM results_book_reservations WHERE championship_id = @championshipId), 0)
      ), @createdBy, @reservedAt)
    `,
      )
      .run({ id, championshipId, createdBy, reservedAt: reservedAt.toISOString() });
  }

  appendBook(
    book: Pick<ResultsBookVersion, 'id' | 'sourceHash' | 'contentJson' | 'findings' | 'requiredSigners'>,
  ): void {
    const result = this.db
      .prepare(
        `
      INSERT INTO results_book_versions (
        id, championship_id, version_number, source_hash, content_json, findings_json, required_signers_json, created_by, created_at
      )
      SELECT id, championship_id, version_number, @sourceHash, @contentJson, @findingsJson, @requiredSignersJson, created_by, reserved_at
      FROM results_book_reservations WHERE id = @id
    `,
      )
      .run({
        id: book.id,
        sourceHash: book.sourceHash,
        contentJson: book.contentJson,
        findingsJson: JSON.stringify(book.findings),
        requiredSignersJson: JSON.stringify(book.requiredSigners),
      });
    if (result.changes !== 1) throw new Error('Results Book reservation not found');
  }

  findBookSummaries(championshipId: string): ResultsBookSummary[] {
    const versions = this.db
      .prepare(
        `
      SELECT b.id, b.championship_id, b.version_number, b.source_hash, b.findings_json, b.required_signers_json,
        b.created_by, b.created_at, f.finalized_at, ps.status AS publicationStatus,
        p.sha256, p.renderer_digest AS rendererDigest, p.official_name AS officialName, p.statement, p.prepared_at AS preparedAt, p.review_saved_at AS reviewSavedAt,
        w.issued_by AS issuedBy, w.reason, w.evidence_reference AS evidenceReference, w.recorded_by AS recordedBy,
        w.recorder_actor_id AS recorderActorId, w.recorded_at AS recordedAt
      FROM results_book_versions b LEFT JOIN results_book_finalizations f ON f.book_id = b.id
      LEFT JOIN results_book_pdf_proofs p ON p.book_id = b.id
      LEFT JOIN results_book_publication_status ps ON ps.book_id=b.id
      LEFT JOIN results_book_withdrawals w ON w.book_id=b.id
      WHERE b.championship_id = ? ORDER BY b.version_number
    `,
      )
      .all(championshipId) as Array<
      Omit<BookRow, 'content_json'> & {
        finalized_at: string | null;
        publicationStatus: ResultsBookSummary['publicationStatus'];
      } & ResultsBookPdfProof &
        ResultsBookWithdrawal
    >;
    const summaries = new Map(
      versions.map((row) => [
        row.id,
        {
          ...toBookHeader(row),
          pdfProof: row.sha256
            ? {
                sha256: row.sha256,
                rendererDigest: row.rendererDigest,
                officialName: row.officialName,
                statement: row.statement,
                preparedAt: row.preparedAt,
                reviewSavedAt: row.reviewSavedAt,
              }
            : null,
          finalizedAt: row.finalized_at === null ? null : new Date(row.finalized_at),
          withdrawal:
            row.publicationStatus === 'WITHDRAWN'
              ? {
                  issuedBy: row.issuedBy,
                  reason: row.reason,
                  evidenceReference: row.evidenceReference,
                  recordedBy: row.recordedBy,
                  recorderActorId: row.recorderActorId,
                  recordedAt: row.recordedAt,
                }
              : null,
          publicationStatus: row.publicationStatus,
          awards: [] as BookAwardRecord[],
          correctionNotices: [] as BookCorrectionNotice[],
          signatures: [] as ResultsBookSignature[],
          exports: [] as ResultsBookExportAttempt[],
        },
      ]),
    );
    const signatures = this.db
      .prepare(
        `
      SELECT s.* FROM results_book_signatures s JOIN results_book_versions b ON b.id = s.book_id
      WHERE b.championship_id = ? ORDER BY s.signed_at, s.rowid
    `,
      )
      .all(championshipId) as SignatureRow[];
    for (const row of signatures) {
      summaries.get(row.book_id)?.signatures.push(toSignature(row));
    }
    const attempts = this.db
      .prepare(
        `
        SELECT e.book_id AS bookId, e.id, e.format, e.purpose, e.started_at AS startedAt, e.status, e.error, e.sha256
        FROM results_book_exports e JOIN results_book_versions b ON b.id = e.book_id
        WHERE b.championship_id = ? ORDER BY e.rowid DESC
      `,
      )
      .all(championshipId) as Array<ResultsBookExportAttempt & { bookId: string }>;
    const awards = this.db
      .prepare(
        'SELECT a.book_id AS bookId,a.record_json AS record FROM results_book_awards a JOIN results_book_versions b ON b.id=a.book_id WHERE b.championship_id=? ORDER BY a.rowid',
      )
      .all(championshipId) as Array<{ bookId: string; record: string }>;
    for (const row of awards) summaries.get(row.bookId)?.awards.push(JSON.parse(row.record) as BookAwardRecord);
    const deliveries = this.db
      .prepare(
        `
      SELECT t.export_id AS exportId, t.record_json AS record
      FROM results_book_transfers t JOIN results_book_exports e ON e.id=t.export_id
      JOIN results_book_versions b ON b.id=e.book_id WHERE b.championship_id=? ORDER BY t.rowid
    `,
      )
      .all(championshipId) as Array<{ exportId: string; record: string }>;
    const byExport = new Map(attempts.map((attempt) => [attempt.id, attempt]));
    for (const { exportId, record } of deliveries) {
      const attempt = byExport.get(exportId)!;
      (attempt.transferEvents ??= []).push(JSON.parse(record) as BookTransferEvent);
    }
    for (const { bookId, ...attempt } of attempts) summaries.get(bookId)?.exports.push(attempt);
    const notices = this.db
      .prepare(
        `
      SELECT n.id, n.book_id AS bookId, n.audience, n.notice_reference AS noticeReference, n.recovery_limits AS recoveryLimits,
        n.notified_at AS notifiedAt, n.recorded_by AS recordedBy, n.recorder_actor_id AS recorderActorId, n.recorded_at AS recordedAt
      FROM results_book_correction_notices n JOIN results_book_versions b ON b.id=n.book_id
      WHERE b.championship_id=? ORDER BY n.rowid
    `,
      )
      .all(championshipId) as Array<BookCorrectionNotice & { bookId: string }>;
    for (const { bookId, ...notice } of notices) summaries.get(bookId)?.correctionNotices.push(notice);
    return [...summaries.values()];
  }

  findBookById(bookId: string): ResultsBookVersion | null {
    const row = this.db.prepare('SELECT * FROM results_book_versions WHERE id = ?').get(bookId) as BookRow | undefined;
    return row ? { ...toBookHeader(row), contentJson: row.content_json } : null;
  }

  startExport(
    id: string,
    bookId: string,
    format: ResultsBookExportAttempt['format'],
    purpose: 'REVIEW' | 'DISTRIBUTION' | 'ARCHIVE',
    startedAt: Date,
  ): void {
    this.db
      .prepare('INSERT INTO results_book_exports (id, book_id, format, purpose, started_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, bookId, format, purpose, startedAt.toISOString());
  }

  finishExport(id: string, outcome: ResultsBookExportOutcome): void {
    const { changes } = this.db
      .prepare(
        "UPDATE results_book_exports SET status = ?, error = ?, sha256 = ? WHERE id = ? AND status = 'UNCONFIRMED'",
      )
      .run(
        outcome.status,
        outcome.status === 'FAILED' ? outcome.error : null,
        outcome.status === 'SUCCEEDED' ? outcome.sha256 : null,
        id,
      );
    if (changes !== 1) throw new Error('Could not record the Results Book export outcome');
  }

  appendSignature(signature: ResultsBookSignature): void {
    this.db
      .prepare(
        `INSERT INTO results_book_signatures (
      id, book_id, appointment_id, role, official_name, statement, signed_at, signing_evidence_json
    ) VALUES (@id, @bookId, @appointmentId, @role, @officialName, @statement, @signedAt, @signingEvidenceJson)`,
      )
      .run({
        ...signature,
        signedAt: signature.signedAt.toISOString(),
        signingEvidenceJson: signature.signingEvidence ? JSON.stringify(signature.signingEvidence) : null,
      });
  }

  findSignatures(bookId: string): ResultsBookSignature[] {
    return (
      this.db
        .prepare('SELECT * FROM results_book_signatures WHERE book_id = ? ORDER BY signed_at, rowid')
        .all(bookId) as SignatureRow[]
    ).map(toSignature);
  }

  savePdfProof(bookId: string, proof: Omit<ResultsBookPdfProof, 'reviewSavedAt'>, bytes: Buffer): void {
    this.db
      .prepare(
        `
      INSERT INTO results_book_pdf_proofs (book_id, sha256, renderer_digest, official_name, statement, prepared_at, pdf, public_projection)
      VALUES (@bookId, @sha256, @rendererDigest, @officialName, @statement, @preparedAt, @bytes, 1)
      ON CONFLICT(book_id) DO NOTHING
    `,
      )
      .run({ bookId, ...proof, bytes });
  }

  recordPdfReviewCopy(bookId: string, sha256: string, savedAt: string): void {
    this.db
      .prepare(
        'UPDATE results_book_pdf_proofs SET review_saved_at = ? WHERE book_id = ? AND sha256 = ? AND review_saved_at IS NULL',
      )
      .run(savedAt, bookId, sha256);
  }

  findPdfProof(bookId: string): (ResultsBookPdfProof & { bytes: Buffer; publicProjection: number }) | null {
    return (
      (this.db
        .prepare(
          `SELECT sha256, renderer_digest AS rendererDigest, official_name AS officialName,
      statement, prepared_at AS preparedAt, review_saved_at AS reviewSavedAt, public_projection AS publicProjection, pdf AS bytes FROM results_book_pdf_proofs WHERE book_id=?`,
        )
        .get(bookId) as (ResultsBookPdfProof & { bytes: Buffer; publicProjection: number }) | undefined) ?? null
    );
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

  recordWithdrawal(bookId: string, withdrawal: ResultsBookWithdrawal): boolean {
    return this.db
      .transaction(() => {
        const result = this.db
          .prepare(
            `INSERT INTO results_book_withdrawals
        (book_id, issued_by, reason, evidence_reference, recorded_by, recorder_actor_id, recorded_at)
        VALUES (@bookId, @issuedBy, @reason, @evidenceReference, @recordedBy, @recorderActorId, @recordedAt)
        ON CONFLICT(book_id) DO NOTHING`,
          )
          .run({ bookId, ...withdrawal });
        if (result.changes === 1) return true;
        const sameDecision = this.db
          .prepare(
            `SELECT 1 FROM results_book_withdrawals
        WHERE book_id=@bookId AND issued_by=@issuedBy AND reason=@reason AND evidence_reference=@evidenceReference`,
          )
          .get({ bookId, ...withdrawal });
        if (!sameDecision) throw new Error('This edition is already withdrawn under a different decision');
        return false;
      })
      .immediate();
  }

  reviewAward(input: BookAwardReviewInput) {
    return this.db.transaction(() => readBookAwardReview(this.db, input))();
  }

  recordAward(bookId: string, record: BookAwardRecord): void {
    this.db
      .transaction(() => {
        const byId = this.db.prepare(
          'SELECT book_id AS bookId,record_json AS record FROM results_book_awards WHERE id=?',
        );
        const read = (id: string) => {
          const row = byId.get(id) as { bookId: string; record: string } | undefined;
          return row && { bookId: row.bookId, record: JSON.parse(row.record) as BookAwardRecord };
        };
        const existing = read(record.id);
        if (existing) {
          if (
            existing.bookId !== bookId ||
            !isDeepStrictEqual(existing.record, { ...record, recordedAt: existing.record.recordedAt })
          )
            throw new Error('This award record ID has different evidence');
          return;
        }
        if (!this.findFinalization(bookId)) throw new Error('A certified original edition is required');
        if (record.action.kind === 'PRESENTED' && record.action.sourceResultId) {
          const matches = this.db
            .prepare<[string, string], { count: number }>(
              `
              SELECT COUNT(*) AS count FROM results_book_versions v,
                json_each(v.content_json, '$.finalResults') event, json_each(event.value, '$.results') result
              WHERE v.id=? AND json_extract(result.value, '$.resultId')=?`,
            )
            .get(bookId, record.action.sourceResultId);
          if (matches?.count !== 1) throw new Error('Select a result recorded once in the certified edition');
        }
        if (record.action.kind === 'FOLLOW_UP') {
          const { presentationId, revisedBookId } = record.action;
          const presentation = read(presentationId);
          if (presentation?.bookId !== bookId || presentation.record.action.kind !== 'PRESENTED')
            throw new Error('Select a presentation recorded on this edition');
          if (record.occurredAt < presentation.record.occurredAt)
            throw new Error('The follow-up predates the presentation');
          const revision = this.db
            .prepare(
              `
          SELECT f.finalized_at AS certifiedAt FROM results_book_versions newer
          JOIN results_book_finalizations f ON f.book_id=newer.id
          JOIN results_book_versions original ON original.id=? AND original.championship_id=newer.championship_id
          WHERE newer.id=? AND newer.version_number>original.version_number
        `,
            )
            .get(bookId, revisedBookId) as { certifiedAt: string } | undefined;
          if (!revision || record.occurredAt < revision.certifiedAt)
            throw new Error('Select a later certified edition in effect by the time of the follow-up');
        }
        this.db
          .prepare('INSERT INTO results_book_awards(id,book_id,record_json) VALUES (?,?,?)')
          .run(record.id, bookId, JSON.stringify(record));
      })
      .immediate();
  }

  recordTransferEvent(
    bookId: string,
    facts: Omit<BookTransferEvent, 'publicationStatus' | 'statusRevision' | 'headPublicationId'>,
  ): void {
    this.db
      .transaction(() => {
        const attempt = this.db
          .prepare(
            'SELECT status,purpose,sha256,started_at AS startedAt FROM results_book_exports WHERE book_id=? AND id=?',
          )
          .get(bookId, facts.exportId) as
          Pick<ResultsBookExportAttempt, 'status' | 'purpose' | 'sha256' | 'startedAt'> | undefined;
        if (attempt?.purpose !== 'DISTRIBUTION' || attempt.status !== 'SUCCEEDED' || facts.sha256 !== attempt.sha256)
          throw new Error('A saved distribution export with the matching digest is required');
        const byId = this.db.prepare('SELECT record_json AS record FROM results_book_transfers WHERE id=?');
        const read = (id: string): BookTransferEvent | undefined => {
          const row = byId.get(id) as { record: string } | undefined;
          return row && (JSON.parse(row.record) as BookTransferEvent);
        };
        const existing = read(facts.id);
        if (existing) {
          const keys = [
            'id',
            'transferId',
            'exportId',
            'event',
            'recipientSystem',
            'reference',
            'sha256',
            'occurredAt',
            'recordedBy',
            'recorderActorId',
          ] as const;
          if (!keys.every((k) => existing[k] === facts[k]))
            throw new Error('This transfer event ID has different evidence');
          return;
        }
        const status = this.findPublicationStatus(bookId);
        if (!status) throw new Error('The publication status is unavailable');
        if (facts.event === 'DISPATCHED') {
          if (
            facts.id !== facts.transferId ||
            status.currentStatus !== 'CURRENT' ||
            facts.occurredAt < attempt.startedAt
          )
            throw new Error('Record a dispatch of the current saved edition with its transfer ID');
        } else {
          const dispatch = read(facts.transferId);
          if (dispatch?.event !== 'DISPATCHED') throw new Error('Record the dispatch first');
          if (dispatch.exportId !== facts.exportId || dispatch.recipientSystem !== facts.recipientSystem)
            throw new Error('The export or recipient differs from the dispatch');
          if (facts.occurredAt < dispatch.occurredAt) throw new Error('The event predates the dispatch');
          if (facts.event === 'ADOPTED') {
            const received = this.db
              .prepare(
                "SELECT json_extract(record_json,'$.occurredAt') AS occurredAt FROM results_book_transfers WHERE transfer_id=? AND event='RECEIVED'",
              )
              .get(facts.transferId) as { occurredAt: string } | undefined;
            if (!received || facts.occurredAt < received.occurredAt)
              throw new Error('Record the recipient receipt before adoption');
          }
          if (facts.event === 'CORRECTION_SENT' && status.currentStatus === 'CURRENT')
            throw new Error('A correction needs a withdrawn or superseded edition');
        }
        const record: BookTransferEvent = {
          ...facts,
          publicationStatus: status.currentStatus,
          statusRevision: status.statusRevision,
          headPublicationId: status.headPublicationId,
        };
        this.db
          .prepare('INSERT INTO results_book_transfers(id,export_id,transfer_id,event,record_json) VALUES (?,?,?,?,?)')
          .run(facts.id, facts.exportId, facts.transferId, facts.event, JSON.stringify(record));
      })
      .immediate();
  }

  recordCorrectionNotice(bookId: string, notice: BookCorrectionNotice): void {
    this.db
      .transaction(() => {
        const params = { bookId, ...notice };
        const result = this.db
          .prepare(
            `
        INSERT INTO results_book_correction_notices
          (id,book_id,audience,notice_reference,recovery_limits,notified_at,recorded_by,recorder_actor_id,recorded_at)
        VALUES (@id,@bookId,@audience,@noticeReference,@recoveryLimits,@notifiedAt,@recordedBy,@recorderActorId,@recordedAt)
        ON CONFLICT(id) DO NOTHING
      `,
          )
          .run(params);
        if (
          result.changes === 0 &&
          !this.db
            .prepare(
              `
        SELECT 1 FROM results_book_correction_notices WHERE id=@id AND book_id=@bookId AND audience=@audience
          AND notice_reference=@noticeReference AND recovery_limits=@recoveryLimits AND notified_at=@notifiedAt
          AND recorded_by=@recordedBy AND recorder_actor_id IS @recorderActorId
      `,
            )
            .get(params)
        )
          throw new Error('This correction notice ID already records different details');
      })
      .immediate();
  }

  commitDistribution(bookId: string, replaceFile: () => void): void {
    this.db
      .transaction(() => {
        if (
          !this.db
            .prepare("SELECT 1 FROM results_book_publication_status WHERE book_id=? AND status='CURRENT'")
            .get(bookId)
        ) {
          throw new BookDistributionStopped();
        }
        replaceFile();
      })
      .immediate();
  }

  appendFinalization(finalization: ResultsBookFinalization): void {
    this.db
      .prepare(
        `INSERT INTO results_book_finalizations (
      id, book_id, source_hash, statement, official_name, finalized_at, pdf_sha256
    ) VALUES (@id, @bookId, @sourceHash, @statement, @officialName, @finalizedAt, @pdfSha256)`,
      )
      .run({
        ...finalization,
        finalizedAt: finalization.finalizedAt.toISOString(),
      });
  }

  findFinalization(bookId: string): ResultsBookFinalization | null {
    const row = this.db.prepare('SELECT * FROM results_book_finalizations WHERE book_id = ?').get(bookId) as
      FinalizationRow | undefined;
    return row
      ? {
          id: row.id,
          bookId: row.book_id,
          sourceHash: row.source_hash,
          statement: row.statement,
          officialName: row.official_name,
          finalizedAt: new Date(row.finalized_at),
          pdfSha256: row.pdf_sha256,
        }
      : null;
  }
}

function toClaim(row: ClaimRow): RecordClaim {
  return {
    id: row.id,
    championshipId: row.championship_id,
    source: JSON.parse(row.source_json) as RecordClaim['source'],
    code: row.record_code,
    resultBasis: row.result_basis,
    benchmarkScoreX10: row.benchmark_score_x10,
    ruleReference: row.rule_reference,
    claimedBy: row.claimed_by,
    achievedAt: new Date(row.achieved_at),
    createdAt: new Date(row.created_at),
  };
}

function toClaimEntry(row: ClaimEntryRow): RecordClaimEntry {
  return {
    id: row.id,
    claimId: row.claim_id,
    type: row.entry_type,
    statement: row.statement,
    officialName: row.official_name,
    appointmentId: row.appointment_id,
    reference: row.reference,
    recordedAt: new Date(row.recorded_at),
  };
}

function toBookHeader(row: Omit<BookRow, 'content_json'>): Omit<ResultsBookVersion, 'contentJson'> {
  return {
    id: row.id,
    championshipId: row.championship_id,
    versionNumber: row.version_number,
    sourceHash: row.source_hash,
    findings: JSON.parse(row.findings_json) as string[],
    requiredSigners: JSON.parse(row.required_signers_json) as ResultsBookVersion['requiredSigners'],
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
  };
}

function toSignature(row: SignatureRow): ResultsBookSignature {
  return {
    id: row.id,
    bookId: row.book_id,
    appointmentId: row.appointment_id,
    role: row.role,
    officialName: row.official_name,
    statement: row.statement,
    signedAt: new Date(row.signed_at),
    signingEvidence: row.signing_evidence_json
      ? (JSON.parse(row.signing_evidence_json) as ResultsBookSignature['signingEvidence'])
      : null,
  };
}
