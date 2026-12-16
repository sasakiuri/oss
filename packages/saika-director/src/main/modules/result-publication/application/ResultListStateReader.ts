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

/** Runs a synchronous read in one database read transaction. */
type ReadTransaction = <T>(read: () => T) => T;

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

  read(eventId: string, resultScope: ResultScope): ResultListState {
    return this.readTransaction(() => {
      const verified = this.verified.read(eventId, resultScope);
      const readiness = this.holds.guard(eventId, resultScope, verified.readiness);
      const official = officialListState(this.officialLists.recorded(eventId, resultScope), readiness);
      return { verification: verified.verification, readiness, official };
    });
  }

  getCurrent(eventId: string, resultScope: ResultScope): ResultPublicationReadiness {
    return this.read(eventId, resultScope).readiness;
  }
}
