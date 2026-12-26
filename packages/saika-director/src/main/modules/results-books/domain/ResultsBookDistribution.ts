// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from 'node:util';

import type {
  BookAwardRecord,
  BookTransferEvent,
  ResultsBookExportAttempt,
  ResultsBookPublicationStatus,
} from '@/shared/ipc/contracts';

/** An award as stored, with the edition it was recorded on. */
export interface StoredBookAward {
  readonly bookId: string;
  readonly record: BookAwardRecord;
}

/** What the stored editions and awards say about an award recorded on an edition. */
export interface BookAwardRecords {
  /** Whether the edition is certified. */
  certified(): boolean;
  award(id: string): StoredBookAward | undefined;
  /** How many rows of the edition's Final result lists carry the result ID. */
  resultCount(resultId: string): { count: number } | undefined;
  /** The certification of a later edition of the same championship. */
  laterCertification(revisedBookId: string): { certifiedAt: string } | undefined;
}

/**
 * An award is recorded once, on a certified edition; a retry must repeat its evidence. A presentation names a result
 * listed once in the edition. A follow-up comes no earlier than its presentation on the same edition and refers to a
 * later edition certified by then. Answers whether the award is new.
 */
export function isNewBookAward(bookId: string, record: BookAwardRecord, records: BookAwardRecords): boolean {
  const existing = records.award(record.id);
  if (existing) {
    if (
      existing.bookId !== bookId ||
      !isDeepStrictEqual(existing.record, { ...record, recordedAt: existing.record.recordedAt })
    )
      throw new Error('This award record ID has different evidence');
    return false;
  }
  if (!records.certified()) throw new Error('A certified original edition is required');
  if (record.action.kind === 'PRESENTED' && record.action.sourceResultId) {
    const matches = records.resultCount(record.action.sourceResultId);
    if (matches?.count !== 1) throw new Error('Select a result recorded once in the certified edition');
  }
  if (record.action.kind === 'FOLLOW_UP') {
    const { presentationId, revisedBookId } = record.action;
    const presentation = records.award(presentationId);
    if (presentation?.bookId !== bookId || presentation.record.action.kind !== 'PRESENTED')
      throw new Error('Select a presentation recorded on this edition');
    if (record.occurredAt < presentation.record.occurredAt) throw new Error('The follow-up predates the presentation');
    const revision = records.laterCertification(revisedBookId);
    if (!revision || record.occurredAt < revision.certifiedAt)
      throw new Error('Select a later certified edition in effect by the time of the follow-up');
  }
  return true;
}

/** A transfer event as reported, before the edition's publication status is attached. */
export type BookTransferFacts = Omit<BookTransferEvent, 'publicationStatus' | 'statusRevision' | 'headPublicationId'>;

/** What the stored export, transfer events and publication status say about a transfer event of an edition. */
export interface BookTransferRecords {
  /** The edition's export the event names. */
  exportAttempt(): Pick<ResultsBookExportAttempt, 'status' | 'purpose' | 'sha256' | 'startedAt'> | undefined;
  event(id: string): BookTransferEvent | undefined;
  publicationStatus(): Omit<ResultsBookPublicationStatus, 'confirmedAt'> | null;
  /** The recipient's receipt of the transfer. */
  receipt(transferId: string): { occurredAt: string } | undefined;
}

/** The evidence a retried transfer event must repeat. */
const transferEvidence = [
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

/**
 * A transfer event refers to a saved distribution export of the edition and is recorded once; a retry must repeat its
 * evidence. A dispatch of the current edition opens a transfer no earlier than its export started. Every later event
 * keeps the dispatch's export and recipient and does not predate it; an adoption follows the recipient's receipt, and
 * a correction needs a withdrawn or superseded edition. Answers the record to store with the edition's publication
 * status, or null for a repeated event.
 */
export function bookTransferRecord(facts: BookTransferFacts, records: BookTransferRecords): BookTransferEvent | null {
  const attempt = records.exportAttempt();
  if (attempt?.purpose !== 'DISTRIBUTION' || attempt.status !== 'SUCCEEDED' || facts.sha256 !== attempt.sha256)
    throw new Error('A saved distribution export with the matching digest is required');
  const existing = records.event(facts.id);
  if (existing) {
    if (!transferEvidence.every((k) => existing[k] === facts[k]))
      throw new Error('This transfer event ID has different evidence');
    return null;
  }
  const status = records.publicationStatus();
  if (!status) throw new Error('The publication status is unavailable');
  if (facts.event === 'DISPATCHED') {
    if (facts.id !== facts.transferId || status.currentStatus !== 'CURRENT' || facts.occurredAt < attempt.startedAt)
      throw new Error('Record a dispatch of the current saved edition with its transfer ID');
  } else {
    const dispatch = records.event(facts.transferId);
    if (dispatch?.event !== 'DISPATCHED') throw new Error('Record the dispatch first');
    if (dispatch.exportId !== facts.exportId || dispatch.recipientSystem !== facts.recipientSystem)
      throw new Error('The export or recipient differs from the dispatch');
    if (facts.occurredAt < dispatch.occurredAt) throw new Error('The event predates the dispatch');
    if (facts.event === 'ADOPTED') {
      const received = records.receipt(facts.transferId);
      if (!received || facts.occurredAt < received.occurredAt)
        throw new Error('Record the recipient receipt before adoption');
    }
    if (facts.event === 'CORRECTION_SENT' && status.currentStatus === 'CURRENT')
      throw new Error('A correction needs a withdrawn or superseded edition');
  }
  return {
    ...facts,
    publicationStatus: status.currentStatus,
    statusRevision: status.statusRevision,
    headPublicationId: status.headPublicationId,
  };
}
