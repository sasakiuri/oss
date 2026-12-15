import type { ResultsBookExportAttempt } from '@/shared/ipc/contracts';

import type {
  ResultsBookFinalization,
  ResultsBookSignature,
  ResultsBookPdfProof,
  ResultsBookSummary,
  ResultsBookVersion,
} from './ResultsBookModels';

export type ResultsBookExportOutcome =
  { status: 'FAILED'; error: string } | { status: 'SUCCEEDED'; sha256: string } | { status: 'CANCELLED' };

/** A championship's Results Book editions with their signatures, PDF proofs, certifications and exports. */
export interface IResultsBookEditionRepository {
  reserveBook(id: string, championshipId: string, createdBy: string, reservedAt: Date): void;
  appendBook(
    book: Pick<ResultsBookVersion, 'id' | 'sourceHash' | 'contentJson' | 'findings' | 'requiredSigners'>,
  ): void;
  /** The championship's editions as listed, with their exports, transfer events, awards, withdrawal and notices. */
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
  commitDistribution(bookId: string, replaceFile: () => void): void;
  appendFinalization(finalization: ResultsBookFinalization): void;
  findFinalization(bookId: string): ResultsBookFinalization | null;
}
