import type Database from 'better-sqlite3';

import { BookDistributionStopped } from '../application/IResultsBookDocumentExporter';
import type {
  BookAwardRecord,
  BookCorrectionNotice,
  BookTransferEvent,
  ResultsBookExportAttempt,
  ResultsBookWithdrawal,
} from '@/shared/ipc/contracts';
import type { IResultsBookEditionRepository, ResultsBookExportOutcome } from '../domain/IResultsBookEditionRepository';
import type {
  ResultsBookFinalization,
  ResultsBookSignature,
  ResultsBookPdfProof,
  ResultsBookSummary,
  ResultsBookVersion,
} from '../domain/ResultsBookModels';
import type { ChampionshipOfficialRole } from '../domain/ResultsBookPolicy';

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

export class SqliteResultsBookEditionRepository implements IResultsBookEditionRepository {
  constructor(private readonly db: Database.Database) {}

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
