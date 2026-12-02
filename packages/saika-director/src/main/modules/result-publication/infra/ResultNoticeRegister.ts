// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { resultNoticeChannels, type PublicResultNotice } from '@/shared/ipc/contracts/resultNotice.schema';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';
import type Database from 'better-sqlite3';
import type {
  RecordResultNotice,
  ResultNoticeRegisterDto,
  ResultNoticeRequest,
  ResultNoticeScope,
} from '@/shared/ipc/contracts/resultNotice.schema';

type Edition = ResultNoticeRegisterDto['editions'][number];
type NoticeRecord = ResultNoticeRegisterDto['records'][number];
type StoredRecord = Omit<NoticeRecord, 'details'> & { detailsJson: string };
const editionColumns = `publication_id AS publicationId, version, purpose, snapshot_revision AS snapshotRevision, published_at AS publishedAt`;
const recordColumns = `id, publication_id AS publicationId, delivery_id AS deliveryId, details_json AS detailsJson,
    occurred_at AS occurredAt, recorded_at AS recordedAt, recorded_by AS recordedBy`;

export class ResultNoticeRegister {
  constructor(
    private readonly db: Database.Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  read(scope: ResultNoticeScope): ResultNoticeRegisterDto {
    return this.db.transaction(() => {
      const records = this.db
        .prepare(
          `SELECT ${recordColumns} FROM result_notice_records
        WHERE event_id=@eventId AND result_scope=@resultScope ORDER BY rowid`,
        )
        .all(scope) as StoredRecord[];
      return {
        editions: this.editions(scope),
        records: records.map(({ detailsJson, ...record }) => ({
          ...record,
          details: JSON.parse(detailsJson) as NoticeRecord['details'],
        })),
      };
    })();
  }

  notice(input: ResultNoticeRequest) {
    return this.db.transaction(() => {
      const edition = this.editions(input).at(-1);
      if (!edition || edition.publicationId !== input.publicationId)
        throw new Error('Select the latest publication. A newer edition may have been issued.');
      checkDesignation(input);
      const { name: eventName } = this.db.prepare('SELECT name FROM events WHERE id=?').get(input.eventId) as {
        name: string;
      };
      return {
        ...edition,
        eventId: input.eventId,
        resultScope: input.resultScope,
        eventName,
        channel: input.channel,
        officialPosting: input.officialPosting,
      };
    })();
  }

  prepare(input: ResultNoticeRequest, board: ResultBoardSnapshotDto): PublicResultNotice {
    return this.db
      .transaction(() => {
        const edition = this.notice(input);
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
        const notice = {
          ...edition,
          checkedAt: board.checkedAt,
          state: board.state,
          protestPending: board.state === 'PROTEST_PENDING' || board.protestPending === true,
        };
        const content = noticeText(notice);
        const sha256 = createHash('sha256').update(content, 'utf8').digest('hex');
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
            board.checkedAt,
            content,
          );
        return { ...notice, content, sha256 };
      })
      .immediate();
  }

  record(input: RecordResultNotice, actor: { id: string; name: string } | null): ResultNoticeRegisterDto {
    return this.db
      .transaction(() => {
        const recordedBy = actor?.name ?? input.recordedBy?.trim();
        if (!recordedBy) throw new Error('Enter the recorder name');
        const now = this.now();
        const editions = this.editions(input);
        const original =
          input.kind === 'FOLLOW_UP'
            ? (this.db
                .prepare(
                  `SELECT ${recordColumns} FROM result_notice_records WHERE event_id=@eventId
           AND result_scope=@resultScope AND id=@deliveryId AND delivery_id IS NULL`,
                )
                .get(input) as StoredRecord | undefined)
            : undefined;
        if (input.kind === 'FOLLOW_UP' && !original) throw new Error('Select the original delivery in this event');
        const publicationId = input.kind === 'DELIVERY' ? input.publicationId : original!.publicationId;
        const edition = editions.find((row) => row.publicationId === publicationId);
        if (!edition) throw new Error('Select a published edition in this event');
        let details: NoticeRecord['details'];
        let earliest = original?.occurredAt ?? edition.publishedAt;
        if (input.kind === 'DELIVERY') {
          checkDesignation(input);
          if (input.artifactSha256) {
            const artifact = this.db
              .prepare(
                `SELECT checked_at AS checkedAt FROM result_notice_files WHERE sha256=?
              AND event_id=? AND result_scope=? AND publication_id=? AND channel=? AND official_posting=?`,
              )
              .get(
                input.artifactSha256,
                input.eventId,
                input.resultScope,
                publicationId,
                input.channel,
                Number(input.officialPosting),
              ) as { checkedAt: string } | undefined;
            if (!artifact)
              throw new Error('The notice file does not match this edition, channel and posting designation');
            if (Date.parse(artifact.checkedAt) > Date.parse(earliest)) earliest = artifact.checkedAt;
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
            if (Date.parse(replacement.publishedAt) > Date.parse(earliest)) earliest = replacement.publishedAt;
          } else if (input.replacementPublicationId)
            throw new Error('Only a replacement delivery references a later edition');
          details = {
            kind: input.kind,
            outcome: input.outcome,
            ...(input.replacementPublicationId ? { replacementPublicationId: input.replacementPublicationId } : {}),
            reference: input.reference,
          };
        }
        const occurredAt = new Date(input.occurredAt);
        if (!Number.isFinite(occurredAt.getTime()) || occurredAt.getTime() < Date.parse(earliest) || occurredAt > now)
          throw new Error('Use the actual time, after publication and the original delivery');
        const entry = {
          id: input.id,
          eventId: input.eventId,
          resultScope: input.resultScope,
          publicationId,
          deliveryId: original?.id ?? null,
          detailsJson: JSON.stringify(details),
          occurredAt: occurredAt.toISOString(),
          recordedBy,
          recorderActorId: actor?.id ?? null,
          recordedAt: now.toISOString(),
        };
        const added = this.db
          .prepare(
            `INSERT INTO result_notice_records
        (id,event_id,result_scope,publication_id,delivery_id,details_json,occurred_at,recorded_by,recorder_actor_id,recorded_at)
        VALUES (@id,@eventId,@resultScope,@publicationId,@deliveryId,@detailsJson,@occurredAt,@recordedBy,@recorderActorId,@recordedAt)
        ON CONFLICT(id) DO NOTHING`,
          )
          .run(entry);
        if (
          !added.changes &&
          !this.db
            .prepare(
              `SELECT 1 FROM result_notice_records WHERE id=@id AND event_id=@eventId AND
          result_scope=@resultScope AND publication_id=@publicationId AND delivery_id IS @deliveryId AND details_json=@detailsJson
          AND occurred_at=@occurredAt AND recorded_by=@recordedBy AND recorder_actor_id IS @recorderActorId`,
            )
            .get(entry)
        )
          throw new Error('This notice ID already records different details');
        return this.read(input);
      })
      .immediate();
  }

  private editions(scope: ResultNoticeScope) {
    return this.db
      .prepare(
        `SELECT ${editionColumns} FROM result_notice_editions
      WHERE event_id=@eventId AND result_scope=@resultScope ORDER BY version`,
      )
      .all(scope) as Edition[];
  }
}
function checkDesignation(input: Pick<ResultNoticeRequest, 'officialPosting' | 'designationReference'>) {
  if (input.officialPosting && !input.designationReference?.trim())
    throw new Error('Enter the event designation for this official posting channel');
}

function noticeText(notice: Omit<PublicResultNotice, 'content' | 'sha256'>) {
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
