// SPDX-License-Identifier: MIT
import type {
  RecordResultNotice,
  ResultNoticeRequest,
  ResultNoticeScope,
} from '@/shared/ipc/contracts/resultNotice.schema';

import type { NoticeEdition, NoticeRecordEntry, StoredNoticeRecord } from './ResultNotice';

/** The published editions of an event's result list and the notices prepared and recorded for them. */
export interface IResultNoticeRepository {
  /** Runs the work in one read transaction. */
  read<T>(work: () => T): T;
  /** Runs the work in one immediate write transaction. */
  write<T>(work: () => T): T;
  editions(scope: ResultNoticeScope): NoticeEdition[];
  records(scope: ResultNoticeScope): StoredNoticeRecord[];
  eventName(eventId: string): string;
  /** An event's delivery record, which a follow-up refers to. */
  delivery(input: Extract<RecordResultNotice, { kind: 'FOLLOW_UP' }>): StoredNoticeRecord | undefined;
  /** The prepared notice file for this edition, channel and posting designation. */
  noticeFile(
    input: Extract<RecordResultNotice, { kind: 'DELIVERY' }> & { artifactSha256: string },
  ): { checkedAt: string } | undefined;
  saveNoticeFile(input: ResultNoticeRequest, checkedAt: string, content: string, sha256: string): void;
  /** Adds the record unless its ID exists; answers whether it was added. */
  addRecord(entry: NoticeRecordEntry): boolean;
  /** Whether a stored record with this ID has these details, time and recorder. */
  hasRecord(entry: NoticeRecordEntry): boolean;
}
