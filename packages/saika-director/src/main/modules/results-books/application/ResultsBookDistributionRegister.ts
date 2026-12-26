// SPDX-License-Identifier: Apache-2.0
import { requiredText, validDate } from '@/main/domain/guards';
import type { IOfficialSigningPolicy } from '@/main/modules/official-signing';
import type {
  RecordBookAwardInput,
  RecordBookCorrectionNoticeInput,
  RecordBookTransferInput,
  WithdrawBookInput,
} from '@/shared/ipc/contracts';
import type { BookAwardReviewInput } from '@/shared/ipc/contracts/bookAwardReview.schema';

import { bookAwardReview, type IBookAwardReviewRecords } from '../domain/BookAwardReview';
import type { IResultsBookDistributionRepository } from '../domain/IResultsBookDistributionRepository';
import type { IResultsBookEditionRepository } from '../domain/IResultsBookEditionRepository';
import { bookTransferRecord, isNewBookAward } from '../domain/ResultsBookDistribution';
import { championshipBook } from '../domain/ResultsBookPolicy';

type Recorder = { id: string; name: string } | null;

/** Records what happens to certified editions: withdrawal, awards, transfers to other systems and correction notices. */
export class ResultsBookDistributionRegister {
  constructor(
    private readonly register: IResultsBookDistributionRepository,
    private readonly reviews: IBookAwardReviewRecords,
    private readonly editions: Pick<IResultsBookEditionRepository, 'findBookById' | 'findFinalization'>,
    private readonly signing: Pick<IOfficialSigningPolicy, 'authorize'>,
    private readonly publicationChanged: (championshipId: string, bookId: string) => void,
    private readonly now: () => Date = () => new Date(),
  ) {}

  getPublicationStatus(bookId: string) {
    const status = this.register.findPublicationStatus(bookId);
    if (!status) throw new Error('No published edition with this ID');
    return { ...status, confirmedAt: this.now().toISOString() };
  }

  withdrawBook(input: WithdrawBookInput): void {
    const book = championshipBook(this.editions.findBookById(input.bookId), input.championshipId);
    if (!this.editions.findFinalization(book.id)) throw new Error('Only a certified Results Book can be withdrawn');
    const issuedBy = requiredText(input.issuedBy, 'Issuing authority');
    const evidenceReference = requiredText(input.evidenceReference, 'Withdrawal decision reference');
    const recorder = this.signing.authorize({
      method: 'EXTERNAL',
      officialName: issuedBy,
      evidenceReference,
      recordedBy: input.recordedBy,
    });
    const withdrawal = {
      issuedBy,
      evidenceReference,
      reason: requiredText(input.reason, 'Withdrawal reason'),
      recordedBy: recorder.recordedBy,
      recorderActorId: recorder.actorId,
      recordedAt: this.now().toISOString(),
    };
    // An edition is withdrawn once; a retry must repeat the recorded decision.
    const changed = this.register.write(() => {
      if (this.register.addWithdrawal(book.id, withdrawal)) return true;
      if (!this.register.hasWithdrawal(book.id, withdrawal))
        throw new Error('This edition is already withdrawn under a different decision');
      return false;
    });
    if (changed) this.publicationChanged(input.championshipId, book.id);
  }

  reviewAward(input: BookAwardReviewInput) {
    return this.reviews.read(() => bookAwardReview(input, this.reviews));
  }

  recordAward(input: RecordBookAwardInput, recorder: Recorder): void {
    const { championshipId, bookId, recordedBy, ...facts } = input;
    championshipBook(this.editions.findBookById(bookId), championshipId);
    const now = this.now();
    const occurred = validDate(new Date(facts.occurredAt), 'Award event time');
    if (occurred > now) throw new Error('Record the award event after it occurred');
    const record = {
      ...facts,
      occurredAt: occurred.toISOString(),
      recordedAt: now.toISOString(),
      recorderActorId: recorder?.id ?? null,
      recordedBy: recorder?.name ?? requiredText(recordedBy ?? '', 'Recorder name'),
    };
    this.register.write(() => {
      const isNew = isNewBookAward(bookId, record, {
        certified: () => Boolean(this.editions.findFinalization(bookId)),
        award: (id) => this.register.award(id),
        resultCount: (resultId) => this.register.resultCount(bookId, resultId),
        laterCertification: (revisedBookId) => this.register.laterCertification(bookId, revisedBookId),
      });
      if (isNew) this.register.addAward(bookId, record);
    });
  }

  recordTransferEvent(input: RecordBookTransferInput, recorder: Recorder): void {
    const { championshipId, bookId, recordedBy, ...facts } = input;
    championshipBook(this.editions.findBookById(bookId), championshipId);
    const now = this.now(),
      occurred = validDate(new Date(facts.occurredAt), 'Transfer event time');
    if (occurred > now) throw new Error('Record the transfer event after it occurred');
    const event = {
      ...facts,
      occurredAt: occurred.toISOString(),
      recordedAt: now.toISOString(),
      recorderActorId: recorder?.id ?? null,
      recordedBy: recorder?.name ?? requiredText(recordedBy ?? '', 'Recorder name'),
      reference: requiredText(facts.reference, 'Transfer evidence reference'),
      recipientSystem: requiredText(facts.recipientSystem, 'Recipient system'),
    };
    this.register.write(() => {
      const record = bookTransferRecord(event, {
        exportAttempt: () => this.register.exportAttempt(bookId, event.exportId),
        event: (id) => this.register.transferEvent(id),
        publicationStatus: () => this.register.findPublicationStatus(bookId),
        receipt: (transferId) => this.register.receipt(transferId),
      });
      if (record) this.register.addTransferEvent(record);
    });
  }

  recordCorrectionNotice(input: RecordBookCorrectionNoticeInput, recorder: Recorder): void {
    const book = championshipBook(this.editions.findBookById(input.bookId), input.championshipId);
    if (this.register.findPublicationStatus(book.id)?.currentStatus !== 'WITHDRAWN') {
      throw new Error('Withdraw the affected edition before recording a correction notice');
    }
    const recordedAt = this.now();
    const notifiedAt = validDate(new Date(input.notifiedAt), 'Notification time');
    if (notifiedAt > recordedAt) throw new Error('Record the correction after notice has been given');
    const notice = {
      id: input.id,
      audience: requiredText(input.audience, 'Recipients and channel'),
      noticeReference: requiredText(input.noticeReference, 'Correction notice reference'),
      recoveryLimits: requiredText(input.recoveryLimits, 'Recovery limits'),
      notifiedAt: notifiedAt.toISOString(),
      recordedBy: recorder?.name ?? requiredText(input.recordedBy ?? '', 'Recorder name'),
      recorderActorId: recorder?.id ?? null,
      recordedAt: recordedAt.toISOString(),
    };
    // A notice is recorded once; a retry must repeat its details.
    this.register.write(() => {
      if (!this.register.addCorrectionNotice(book.id, notice) && !this.register.hasCorrectionNotice(book.id, notice))
        throw new Error('This correction notice ID already records different details');
    });
  }
}
