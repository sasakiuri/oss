import type { ResultScope } from '@/shared/ipc/contracts';

import type { GuardedResultPublicationReadiness } from './GuardedResultPublicationReadiness';
import type {
  IResultListStateReader,
  IResultPublicationReadiness,
  ResultListState,
  ResultPublicationReadiness,
} from './ResultPublicationPorts';

/** Runs a synchronous read in one database read transaction. */
type ReadTransaction = <T>(read: () => T) => T;

/**
 * The one place that reads the current result list: a single verification, its publication readiness and the
 * operational holds, in one synchronous read transaction. A board, a Results Book or a publication command built
 * from one read describes one revision.
 */
export class ResultListStateReader implements IResultListStateReader, IResultPublicationReadiness {
  constructor(
    private readonly verified: IResultListStateReader,
    private readonly holds: Pick<GuardedResultPublicationReadiness, 'guard'>,
    private readonly readTransaction: ReadTransaction,
  ) {}

  read(eventId: string, resultScope: ResultScope): ResultListState {
    return this.readTransaction(() => {
      const { verification, readiness } = this.verified.read(eventId, resultScope);
      return { verification, readiness: this.holds.guard(eventId, resultScope, readiness) };
    });
  }

  getCurrent(eventId: string, resultScope: ResultScope): ResultPublicationReadiness {
    return this.read(eventId, resultScope).readiness;
  }
}
