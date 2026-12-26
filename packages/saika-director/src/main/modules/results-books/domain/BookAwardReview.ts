// SPDX-License-Identifier: Apache-2.0
import { sha256Hex } from '@/main/domain/sha256Json';
import type { BookAwardRecord } from '@/shared/ipc/contracts';
import type { BookAwardReview, BookAwardReviewInput } from '@/shared/ipc/contracts/bookAwardReview.schema';

/** A result row of an edition's Final result lists as an award review compares it. */
export type AwardReviewRow = BookAwardReview['revised'][number];
/** A result row as stored: its fields and its JSON text. */
export type StoredAwardReviewRow = Omit<AwardReviewRow, 'rowDigest'> & { contents: string };

/** The editions, presentation, result rows and related cases an award review compares. */
export interface BookAwardReviewRecords {
  /** An edition of the championship; certified when a finalization certifies its source hash. */
  edition(championshipId: string, bookId: string): BookAwardReview['originalEdition'] | undefined;
  /** The award recorded on the edition under this ID. */
  presentation(bookId: string, presentationId: string): BookAwardRecord | undefined;
  /** The rows of the edition's Final result lists with this result ID. */
  results(bookId: string, resultId: string): StoredAwardReviewRow[];
  /** The edition's rows of the original row's event, scope, participant and subject kind, by result ID. */
  matchingResults(bookId: string, original: AwardReviewRow): StoredAwardReviewRow[];
  /** The score corrections of the original row's participant and scope that name one of the result IDs. */
  corrections(original: AwardReviewRow, resultIds: readonly string[]): BookAwardReview['corrections'];
  /** The team roster requests of the event that list or propose the participant, or concern the pair itself. */
  rosterRequests(original: AwardReviewRow): BookAwardReview['rosterRequests'];
}

/** The award review records, read in one transaction. */
export interface IBookAwardReviewRecords extends BookAwardReviewRecords {
  read<T>(work: () => T): T;
}

function comparedRow({ contents, ...fields }: StoredAwardReviewRow): AwardReviewRow {
  return { ...fields, rowDigest: sha256Hex(contents) };
}

/**
 * Compares the result a presentation on a certified edition was based on with the same participant's rows in a later
 * edition of the championship, and lists the score corrections and team roster requests that concern them.
 */
export function bookAwardReview(input: BookAwardReviewInput, records: BookAwardReviewRecords): BookAwardReview {
  const { championshipId, bookId, revisedBookId, presentationId } = input;
  const first = records.edition(championshipId, bookId),
    later = records.edition(championshipId, revisedBookId);
  if (!first?.certified || !later || later.version <= first.version)
    throw new Error('Select a certified original and a later edition of the same championship');
  const originalEdition = first,
    revisedEdition = later;
  const presentation = records.presentation(bookId, presentationId);
  if (presentation?.action.kind !== 'PRESENTED')
    throw new Error('Select a presentation recorded on the original edition');

  const sourceResultId = presentation.action.sourceResultId;
  const base = { presentationId, originalEdition, revisedEdition };
  const originalRows = sourceResultId ? records.results(bookId, sourceResultId) : [];
  if (originalRows.length !== 1)
    return {
      ...base,
      state: 'ORIGINAL_RESULT_UNIDENTIFIED',
      original: null,
      revised: [],
      corrections: [],
      rosterRequests: [],
    };
  const original = comparedRow(originalRows[0]!);
  const revised = records.matchingResults(revisedBookId, original).map(comparedRow);
  const corrections = records.corrections(original, [original.resultId, ...revised.map((r) => r.resultId)]);
  const rosterRequests = records.rosterRequests(original);
  return { ...base, state: compareRows(original, revised), original, revised, corrections, rosterRequests };
}

function compareRows(original: AwardReviewRow, revised: AwardReviewRow[]): BookAwardReview['state'] {
  if (!revised.length) return 'RESULT_MISSING';
  if (revised.length > 1) return 'RESULT_AMBIGUOUS';
  const next = revised[0]!;
  if (original.resultId !== next.resultId) return 'RESULT_REPLACED';
  if (original.rowDigest !== next.rowDigest) return 'RESULT_CHANGED';
  if (original.snapshotRevision !== next.snapshotRevision) return 'RESULT_SOURCE_CHANGED';
  return 'RESULT_UNCHANGED';
}
