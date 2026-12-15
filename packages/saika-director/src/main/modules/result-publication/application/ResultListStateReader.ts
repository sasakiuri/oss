import type { ResultScope } from '@/shared/ipc/contracts';

import type { GuardedResultPublicationReadiness } from './GuardedResultPublicationReadiness';
import type {
  IResultListStateReader,
  IResultPublicationReadiness,
  ResultListState,
  ResultPublicationReadiness,
} from './ResultPublicationPorts';

/**
 * The one place that reads the current result list: a single verification, its publication readiness and the
 * operational holds. A board, a Results Book or a publication command built from one read describes one revision.
 */
export class ResultListStateReader implements IResultListStateReader, IResultPublicationReadiness {
  constructor(
    private readonly verified: IResultListStateReader,
    private readonly holds: Pick<GuardedResultPublicationReadiness, 'guard'>,
  ) {}

  async read(eventId: string, resultScope: ResultScope): Promise<ResultListState> {
    const { verification, readiness } = await this.verified.read(eventId, resultScope);
    return { verification, readiness: await this.holds.guard(eventId, resultScope, readiness) };
  }

  async getCurrent(eventId: string, resultScope: ResultScope): Promise<ResultPublicationReadiness> {
    return (await this.read(eventId, resultScope)).readiness;
  }
}
