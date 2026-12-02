import type { BookAwardReview, BookAwardReviewInput } from '@/shared/ipc/contracts/bookAwardReview.schema';
import type {
  BookAwardRecord,
  BookCorrectionNotice,
  BookTransferEvent,
  ResultsBookExportAttempt,
  ResultsBookWithdrawal,
  ResultsBookPublicationStatus,
} from '@/shared/ipc/contracts';

import type {
  ChampionshipOfficialEntry,
  RecordClaim,
  RecordClaimEntry,
  ResultsBookFinalization,
  ResultsBookSignature,
  ResultsBookPdfProof,
  ResultsBookSummary,
  ResultsBookVersion,
} from './ResultsBookModels';

export type ResultsBookExportOutcome =
  { status: 'FAILED'; error: string } | { status: 'SUCCEEDED'; sha256: string } | { status: 'CANCELLED' };

export interface IResultsBookRepository {
  appendOfficialEntry(entry: ChampionshipOfficialEntry): void;
  findOfficialEntries(championshipId: string): ChampionshipOfficialEntry[];
  appendRecordClaim(claim: RecordClaim): void;
  appendRecordClaimEntry(entry: RecordClaimEntry): void;
  findRecordClaims(championshipId: string): RecordClaim[];
  findRecordClaimById(claimId: string): RecordClaim | null;
  findRecordClaimEntries(claimIds: readonly string[]): Map<string, RecordClaimEntry[]>;
  reserveBook(id: string, championshipId: string, createdBy: string, reservedAt: Date): void;
  appendBook(
    book: Pick<ResultsBookVersion, 'id' | 'sourceHash' | 'contentJson' | 'findings' | 'requiredSigners'>,
  ): void;
  findBookSummaries(championshipId: string): ResultsBookSummary[];
  findBookById(bookId: string): ResultsBookVersion | null;
  startExport(
    id: string,
    bookId: string,
    format: ResultsBookExportAttempt['format'],
    purpose: 'REVIEW' | 'DISTRIBUTION' | 'ARCHIVE',
    startedAt: Date,
  ): void;
  finishExport(id: string, outcome: ResultsBookExportOutcome): void;
  appendSignature(signature: ResultsBookSignature): void;
  findSignatures(bookId: string): ResultsBookSignature[];
  savePdfProof(bookId: string, proof: Omit<ResultsBookPdfProof, 'reviewSavedAt'>, bytes: Buffer): void;
  recordPdfReviewCopy(bookId: string, sha256: string, savedAt: string): void;
  findPdfProof(bookId: string): (ResultsBookPdfProof & { bytes: Buffer; publicProjection: number }) | null;
  findPublicationStatus(bookId: string): Omit<ResultsBookPublicationStatus, 'confirmedAt'> | null;
  recordWithdrawal(bookId: string, withdrawal: ResultsBookWithdrawal): boolean;
  reviewAward(input: BookAwardReviewInput): BookAwardReview;
  recordAward(bookId: string, record: BookAwardRecord): void;
  recordTransferEvent(
    bookId: string,
    event: Omit<BookTransferEvent, 'publicationStatus' | 'statusRevision' | 'headPublicationId'>,
  ): void;
  recordCorrectionNotice(bookId: string, notice: BookCorrectionNotice): void;
  commitDistribution(bookId: string, replaceFile: () => void): void;
  appendFinalization(finalization: ResultsBookFinalization): void;
  findFinalization(bookId: string): ResultsBookFinalization | null;
}
