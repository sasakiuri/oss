// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';

import type {
  RecordResultNotice,
  ResultNoticeRequest,
  ResultNoticeScope,
} from '@/shared/ipc/contracts/resultNotice.schema';

import type { IResultNoticeRepository } from '../domain/IResultNoticeRepository';
import type { NoticeEdition, NoticeRecordEntry, StoredNoticeRecord } from '../domain/ResultNotice';

const editionColumns = `publication_id AS publicationId, version, purpose, snapshot_revision AS snapshotRevision, published_at AS publishedAt`;
const recordColumns = `id, publication_id AS publicationId, delivery_id AS deliveryId, details_json AS detailsJson,
    occurred_at AS occurredAt, recorded_at AS recordedAt, recorded_by AS recordedBy`;

export class SqliteResultNoticeRepository implements IResultNoticeRepository {
  constructor(private readonly db: Database.Database) {}

  read<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  write<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }

  editions(scope: ResultNoticeScope): NoticeEdition[] {
    return this.db
      .prepare(
        `SELECT ${editionColumns} FROM result_notice_editions
      WHERE event_id=@eventId AND result_scope=@resultScope ORDER BY version`,
      )
      .all(scope) as NoticeEdition[];
  }

  records(scope: ResultNoticeScope): StoredNoticeRecord[] {
    return this.db
      .prepare(
        `SELECT ${recordColumns} FROM result_notice_records
        WHERE event_id=@eventId AND result_scope=@resultScope ORDER BY rowid`,
      )
      .all(scope) as StoredNoticeRecord[];
  }

  eventName(eventId: string): string {
    const { name } = this.db.prepare('SELECT name FROM events WHERE id=?').get(eventId) as { name: string };
    return name;
  }

  delivery(input: Extract<RecordResultNotice, { kind: 'FOLLOW_UP' }>): StoredNoticeRecord | undefined {
    return this.db
      .prepare(
        `SELECT ${recordColumns} FROM result_notice_records WHERE event_id=@eventId
           AND result_scope=@resultScope AND id=@deliveryId AND delivery_id IS NULL`,
      )
      .get(input) as StoredNoticeRecord | undefined;
  }

  noticeFile(
    input: Extract<RecordResultNotice, { kind: 'DELIVERY' }> & { artifactSha256: string },
  ): { checkedAt: string } | undefined {
    return this.db
      .prepare(
        `SELECT checked_at AS checkedAt FROM result_notice_files WHERE sha256=?
              AND event_id=? AND result_scope=? AND publication_id=? AND channel=? AND official_posting=?`,
      )
      .get(
        input.artifactSha256,
        input.eventId,
        input.resultScope,
        input.publicationId,
        input.channel,
        Number(input.officialPosting),
      ) as { checkedAt: string } | undefined;
  }

  saveNoticeFile(input: ResultNoticeRequest, checkedAt: string, content: string, sha256: string): void {
    this.db
      .prepare(
        `INSERT INTO result_notice_files
        (sha256,event_id,result_scope,publication_id,channel,official_posting,checked_at,content)
        VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(sha256) DO NOTHING`,
      )
      .run(
        sha256,
        input.eventId,
        input.resultScope,
        input.publicationId,
        input.channel,
        Number(input.officialPosting),
        checkedAt,
        content,
      );
  }

  addRecord(entry: NoticeRecordEntry): boolean {
    return (
      this.db
        .prepare(
          `INSERT INTO result_notice_records
        (id,event_id,result_scope,publication_id,delivery_id,details_json,occurred_at,recorded_by,recorder_actor_id,recorded_at)
        VALUES (@id,@eventId,@resultScope,@publicationId,@deliveryId,@detailsJson,@occurredAt,@recordedBy,@recorderActorId,@recordedAt)
        ON CONFLICT(id) DO NOTHING`,
        )
        .run(entry).changes > 0
    );
  }

  hasRecord(entry: NoticeRecordEntry): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM result_notice_records WHERE id=@id AND event_id=@eventId AND
          result_scope=@resultScope AND publication_id=@publicationId AND delivery_id IS @deliveryId AND details_json=@detailsJson
          AND occurred_at=@occurredAt AND recorded_by=@recordedBy AND recorder_actor_id IS @recorderActorId`,
        )
        .get(entry),
    );
  }
}
