import type { ResultScope } from '@/shared/ipc/contracts';

import { officialListState, type OfficialResultLists } from './OfficialResultLists';
import type { PublicationHolds } from './PublicationHolds';
import type {
  IResultListStateReader,
  IResultPublicationReadiness,
  IVerifiedResultListReader,
  ResultListState,
  ResultPublicationReadiness,
} from './ResultPublicationPorts';

import type { ReadTransaction } from './ResultPublicationPorts';

/**
 * The one place that reads the current result list: a single verification, its publication readiness, the
 * operational holds and the recorded Official revision, in one synchronous read transaction. A board, a Results
 * Book or a publication command built from one read describes one revision.
 */
export class ResultListStateReader implements IResultListStateReader, IResultPublicationReadiness {
  constructor(
    private readonly verified: IVerifiedResultListReader,
    private readonly holds: Pick<PublicationHolds, 'guard'>,
    private readonly officialLists: Pick<OfficialResultLists, 'recorded'>,
    private readonly readTransaction: ReadTransaction,
  ) {}

  /** Used inside the caller's read transaction when it reads the journal or declaration itself. */
  readonly guarded: IVerifiedResultListReader = {
    read: (eventId, resultScope) => {
      const verified = this.verified.read(eventId, resultScope);
      return { ...verified, readiness: this.holds.guard(eventId, resultScope, verified.readiness) };
    },
  };

  read(eventId: string, resultScope: ResultScope): ResultListState {
    return this.readTransaction(() => {
      const list = this.guarded.read(eventId, resultScope);
      const official = officialListState(this.officialLists.recorded(eventId, resultScope), list.readiness);
      return { ...list, official };
    });
  }

  getCurrent(eventId: string, resultScope: ResultScope): ResultPublicationReadiness {
    return this.readTransaction(() => this.guarded.read(eventId, resultScope).readiness);
  }
}
