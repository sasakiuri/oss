// SPDX-License-Identifier: Apache-2.0
import type {
  BookAwardRecord,
  BookCorrectionNotice,
  BookTransferEvent,
  ResultsBookPublicationStatus,
  ResultsBookWithdrawal,
} from '@/shared/ipc/contracts';

import type { BookAwardRecords, BookTransferRecords, StoredBookAward } from './ResultsBookDistribution';

/** What happened to certified editions: their withdrawals, awards, transfer events and correction notices. */
export interface IResultsBookDistributionRepository {
  /** Runs the work in one immediate write transaction. */
  write<T>(work: () => T): T;
  findPublicationStatus(bookId: string): Omit<ResultsBookPublicationStatus, 'confirmedAt'> | null;
  /** Adds the edition's withdrawal unless it has one; answers whether it was added. */
  addWithdrawal(bookId: string, withdrawal: ResultsBookWithdrawal): boolean;
  /** Whether the edition's withdrawal names this authority, reason and decision reference. */
  hasWithdrawal(bookId: string, withdrawal: ResultsBookWithdrawal): boolean;
  award(id: string): StoredBookAward | undefined;
  resultCount(bookId: string, resultId: string): ReturnType<BookAwardRecords['resultCount']>;
  laterCertification(bookId: string, revisedBookId: string): ReturnType<BookAwardRecords['laterCertification']>;
  addAward(bookId: string, record: BookAwardRecord): void;
  exportAttempt(bookId: string, exportId: string): ReturnType<BookTransferRecords['exportAttempt']>;
  transferEvent(id: string): BookTransferEvent | undefined;
  receipt(transferId: string): ReturnType<BookTransferRecords['receipt']>;
  addTransferEvent(record: BookTransferEvent): void;
  /** Adds the notice unless its ID exists; answers whether it was added. */
  addCorrectionNotice(bookId: string, notice: BookCorrectionNotice): boolean;
  /** Whether the stored notice with this ID has these details, notification time and recorder. */
  hasCorrectionNotice(bookId: string, notice: BookCorrectionNotice): boolean;
}
