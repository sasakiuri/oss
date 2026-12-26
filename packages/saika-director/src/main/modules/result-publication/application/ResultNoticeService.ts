// SPDX-License-Identifier: Apache-2.0
import type { IChampionshipRecordReader } from '@/main/modules/championship';
import { sha256Hex } from '@/main/domain/sha256Json';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';
import type {
  PublicResultNotice,
  RecordResultNotice,
  ResultNoticeRegisterDto,
  ResultNoticeRequest,
  ResultNoticeScope,
} from '@/shared/ipc/contracts/resultNotice.schema';

import type { IResultNoticeRepository } from '../domain/IResultNoticeRepository';
import { boardNotice, noticeEdition, noticeRecordEntry, noticeText, type NoticeRecord } from '../domain/ResultNotice';

/** Prepares notices of the published result editions and records their deliveries and follow-ups. */
export class ResultNoticeService {
  constructor(
    private readonly notices: IResultNoticeRepository,
    private readonly events: Pick<IChampionshipRecordReader, 'event'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  read(scope: ResultNoticeScope): ResultNoticeRegisterDto {
    return this.notices.read(() => {
      const records = this.notices.records(scope);
      return {
        editions: this.notices.editions(scope),
        records: records.map(({ detailsJson, ...record }) => ({
          ...record,
          details: JSON.parse(detailsJson) as NoticeRecord['details'],
        })),
      };
    });
  }

  /** The latest edition, as a notice for the requested channel would describe it. */
  notice(input: ResultNoticeRequest) {
    return this.notices.read(() =>
      noticeEdition(input, this.notices.editions(input), () => {
        const { name } = this.events.event(input.eventId)!;
        return name;
      }),
    );
  }

  prepare(input: ResultNoticeRequest, board: ResultBoardSnapshotDto): PublicResultNotice {
    return this.notices.write(() => {
      const notice = boardNotice(input, this.notice(input), board);
      const content = noticeText(notice);
      const sha256 = sha256Hex(content);
      this.notices.saveNoticeFile(input, board.checkedAt, content, sha256);
      return { ...notice, content, sha256 };
    });
  }

  record(input: RecordResultNotice, actor: { id: string; name: string } | null): ResultNoticeRegisterDto {
    return this.notices.write(() => {
      const entry = noticeRecordEntry(input, {
        actor,
        now: this.now(),
        editions: this.notices.editions(input),
        original: input.kind === 'FOLLOW_UP' ? this.notices.delivery(input) : undefined,
        artifact:
          input.kind === 'DELIVERY' && input.artifactSha256
            ? this.notices.noticeFile({ ...input, artifactSha256: input.artifactSha256 })
            : undefined,
      });
      if (!this.notices.addRecord(entry) && !this.notices.hasRecord(entry))
        throw new Error('This notice ID already records different details');
      return this.read(input);
    });
  }
}
