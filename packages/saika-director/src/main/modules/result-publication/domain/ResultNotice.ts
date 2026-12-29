// SPDX-License-Identifier: Apache-2.0
import { compareUtcInstants } from '@/main/domain/compareUtcInstants';
import { normalizeUtcInstant } from '@/main/domain/normalizeUtcInstant';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';
import {
  resultNoticeChannels,
  type PublicResultNotice,
  type RecordResultNotice,
  type ResultNoticeRegisterDto,
  type ResultNoticeRequest,
} from '@/shared/ipc/contracts/resultNotice.schema';

export type NoticeEdition = ResultNoticeRegisterDto['editions'][number];
export type NoticeRecord = ResultNoticeRegisterDto['records'][number];
export type NoticeRequestEdition = NoticeEdition &
  Pick<PublicResultNotice, 'eventId' | 'resultScope' | 'eventName' | 'channel' | 'officialPosting'>;

/** A notice record as stored: its details as the JSON text they were saved with. */
export interface StoredNoticeRecord extends Omit<NoticeRecord, 'details'> {
  readonly detailsJson: string;
}

/** A record ready to store; a retried request must match a stored one in every field. */
export interface NoticeRecordEntry {
  readonly id: string;
  readonly eventId: string;
  readonly resultScope: RecordResultNotice['resultScope'];
  readonly publicationId: string;
  readonly deliveryId: string | null;
  readonly detailsJson: string;
  readonly occurredAt: string;
  readonly recordedBy: string;
  readonly recorderActorId: string | null;
  readonly recordedAt: string;
}

export function assertDesignation(input: Pick<ResultNoticeRequest, 'officialPosting' | 'designationReference'>) {
  if (input.officialPosting && !input.designationReference?.trim())
    throw new Error('Enter the event designation for this official posting channel');
}

/** Only the latest edition can be noticed, and an official posting names its designation. */
export function noticeEdition(
  input: ResultNoticeRequest,
  editions: readonly NoticeEdition[],
  eventName: () => string,
): NoticeRequestEdition {
  const edition = editions.at(-1);
  if (!edition || edition.publicationId !== input.publicationId)
    throw new Error('Select the latest publication. A newer edition may have been issued.');
  assertDesignation(input);
  return {
    ...edition,
    eventId: input.eventId,
    resultScope: input.resultScope,
    eventName: eventName(),
    channel: input.channel,
    officialPosting: input.officialPosting,
  };
}

/** A notice describes the board as it stands, which must show the edition the notice is for. */
export function boardNotice(
  input: ResultNoticeRequest,
  edition: NoticeRequestEdition,
  board: ResultBoardSnapshotDto,
): Omit<PublicResultNotice, 'content' | 'sha256'> {
  if (
    board.eventId !== input.eventId ||
    board.resultScope !== input.resultScope ||
    board.state === 'DRAFT' ||
    board.state === 'REVIEW_REQUIRED' ||
    board.snapshotRevision !== edition.snapshotRevision ||
    (edition.purpose === 'FINAL_RESULTS' && board.state !== 'OFFICIAL') ||
    (edition.purpose === 'FINALS_DECLARATION' && board.state !== 'FINAL') ||
    (edition.purpose === 'PRELIMINARY_RESULTS' && (board.state === 'OFFICIAL' || board.state === 'FINAL'))
  )
    throw new Error('The published results require review before preparing another notice');
  return {
    ...edition,
    checkedAt: board.checkedAt,
    state: board.state,
    protestPending: board.state === 'PROTEST_PENDING' || board.protestPending === true,
  };
}

export function noticeText(notice: Omit<PublicResultNotice, 'content' | 'sha256'>) {
  return [
    notice.eventName.replace(/[\r\n\u0085\u2028\u2029]/gu, ' '),
    `Purpose: ${notice.purpose}`,
    `Edition: ${notice.version} · ${notice.publicationId}`,
    `Result list revision: ${notice.snapshotRevision}`,
    `Event: ${notice.eventId} · ${notice.resultScope}`,
    `Published: ${notice.publishedAt}`,
    `Channel: ${resultNoticeChannels[notice.channel]} · ${notice.officialPosting ? 'Official posting' : 'Information copy'}`,
    `Status at ${notice.checkedAt}: ${notice.state}`,
    ...(notice.protestPending ? ['Protest pending.'] : []),
    'Check with the event office for later editions.',
    '',
  ].join('\n');
}

/** The facts a delivery or follow-up record is checked against. */
export interface NoticeRecordFacts {
  readonly actor: { readonly id: string; readonly name: string } | null;
  readonly now: Date;
  readonly editions: readonly NoticeEdition[];
  /** The original delivery a follow-up refers to, if it exists in this event. */
  readonly original: StoredNoticeRecord | undefined;
  /** The prepared notice file a delivery cites, if it matches the delivery's edition and designation. */
  readonly artifact: { readonly checkedAt: string } | undefined;
}

function noticeTime(value: string, earliest: readonly string[], now: Date): string {
  // Retries compare the stored text, so timestamps denoting the same instant must agree.
  const occurredAt = normalizeUtcInstant(value);
  const recordedAt = Number.isFinite(now.getTime()) ? normalizeUtcInstant(now.toISOString()) : null;
  if (
    !occurredAt ||
    !recordedAt ||
    earliest.some((bound) => !normalizeUtcInstant(bound) || compareUtcInstants(occurredAt, bound) < 0) ||
    compareUtcInstants(occurredAt, recordedAt) > 0
  )
    throw new Error('Use the actual time, after publication and the original delivery');
  return occurredAt;
}

/**
 * A delivery follows its edition and the notice file it sends; a follow-up follows its delivery and names a later
 * edition only when it sent a replacement. Every record happened at an actual time no later than now.
 */
export function noticeRecordEntry(input: RecordResultNotice, facts: NoticeRecordFacts): NoticeRecordEntry {
  const recordedBy = facts.actor?.name ?? input.recordedBy?.trim();
  if (!recordedBy) throw new Error('Enter the recorder name');
  const { editions, original, now } = facts;
  if (input.kind === 'FOLLOW_UP' && !original) throw new Error('Select the original delivery in this event');
  const publicationId = input.kind === 'DELIVERY' ? input.publicationId : original!.publicationId;
  const edition = editions.find((row) => row.publicationId === publicationId);
  if (!edition) throw new Error('Select a published edition in this event');
  let details: NoticeRecord['details'];
  const earliest = [edition.publishedAt];
  if (original) earliest.push(original.occurredAt);
  if (input.kind === 'DELIVERY') {
    assertDesignation(input);
    if (input.artifactSha256) {
      if (!facts.artifact)
        throw new Error('The notice file does not match this edition, channel and posting designation');
      earliest.push(facts.artifact.checkedAt);
    }
    details = {
      ...(input.artifactSha256 ? { artifactSha256: input.artifactSha256 } : {}),
      kind: input.kind,
      channel: input.channel,
      officialPosting: input.officialPosting,
      ...(input.officialPosting ? { designationReference: input.designationReference } : {}),
      audience: input.audience,
      reference: input.reference,
    };
  } else {
    if (input.outcome === 'REPLACEMENT_SENT') {
      const replacement = editions.find((row) => row.publicationId === input.replacementPublicationId);
      if (!replacement || replacement.version <= edition.version)
        throw new Error('Select a later edition in the same event');
      earliest.push(replacement.publishedAt);
    } else if (input.replacementPublicationId)
      throw new Error('Only a replacement delivery references a later edition');
    details = {
      kind: input.kind,
      outcome: input.outcome,
      ...(input.replacementPublicationId ? { replacementPublicationId: input.replacementPublicationId } : {}),
      reference: input.reference,
    };
  }
  const occurredAt = noticeTime(input.occurredAt, earliest, now);
  return {
    id: input.id,
    eventId: input.eventId,
    resultScope: input.resultScope,
    publicationId,
    deliveryId: original?.id ?? null,
    detailsJson: JSON.stringify(details),
    occurredAt,
    recordedBy,
    recorderActorId: facts.actor?.id ?? null,
    recordedAt: now.toISOString(),
  };
}
