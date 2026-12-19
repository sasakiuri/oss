import type { ResultScope } from '@/shared/ipc/contracts';

import { officialListState, type OfficialResultLists } from './OfficialResultLists';
import type { PublicationHolds } from './PublicationHolds';
import type {
  IResultListStateReader,
  PublicationReadinessSource,
  ReadTransaction,
  IResultPublicationReadiness,
  IVerifiedResultListReader,
  ResultListState,
  ResultPublicationReadiness,
} from './ResultPublicationPorts';

/**
 * The one place that reads the current result list: a single verification, its publication readiness, the
 * operational holds and the recorded Official revision, in one synchronous read transaction. A board, a Results
 * Book or a publication command built from one read describes one revision.
 */
export class ResultListStateReader implements IResultListStateReader, PublicationReadinessSource {
  constructor(
    private readonly verified: IVerifiedResultListReader,
    private readonly holds: Pick<PublicationHolds, 'guard'>,
    private readonly officialLists: Pick<OfficialResultLists, 'recorded'>,
    private readonly readTransaction: ReadTransaction,
  ) {}

  private readonly guarded: IVerifiedResultListReader & IResultPublicationReadiness = {
    getCurrent: (eventId, scope) => this.guarded.read(eventId, scope).readiness,
    read: (eventId, resultScope) => {
      const verified = this.verified.read(eventId, resultScope);
      return { ...verified, readiness: this.holds.guard(eventId, resultScope, verified.readiness) };
    },
  };

  withSnapshot<T>(read: (source: IVerifiedResultListReader & IResultPublicationReadiness) => T): T {
    return this.readTransaction(() => read(this.guarded));
  }

  read(eventId: string, resultScope: ResultScope): ResultListState {
    return this.withSnapshot((source) => {
      const list = source.read(eventId, resultScope);
      const official = officialListState(this.officialLists.recorded(eventId, resultScope), list.readiness);
      return { ...list, official };
    });
  }

  getCurrent(eventId: string, resultScope: ResultScope): ResultPublicationReadiness {
    return this.withSnapshot((source) => source.getCurrent(eventId, resultScope));
  }
}
