import type { ResultScope } from '@/shared/ipc/contracts';
import type {
  IResultPublicationBlocker,
  IResultPublicationReadiness,
  ResultPublicationReadiness,
} from './ResultPublicationPorts';

/** Decorates any scoring-readiness source with independently replaceable operational holds. */
export class GuardedResultPublicationReadiness implements IResultPublicationReadiness {
  constructor(
    private readonly source: IResultPublicationReadiness,
    private readonly blockers: readonly IResultPublicationBlocker[],
  ) {}

  async getCurrent(eventId: string, resultScope: ResultScope): Promise<ResultPublicationReadiness> {
    return this.guard(eventId, resultScope, await this.source.getCurrent(eventId, resultScope));
  }

  /** Adds the operational holds to a readiness read from the source. */
  async guard(
    eventId: string,
    resultScope: ResultScope,
    readiness: ResultPublicationReadiness,
  ): Promise<ResultPublicationReadiness> {
    const blockerIssues = (
      await Promise.all(this.blockers.map((blocker) => blocker.getIssues(eventId, resultScope)))
    ).flat();
    const preliminaryHolds = [
      ...new Set([
        ...(readiness.preliminaryHolds ?? []),
        ...blockerIssues.flatMap((issue) => (typeof issue === 'string' ? [] : [issue.message])),
      ]),
    ];
    return {
      ...readiness,
      ...(preliminaryHolds.length ? { preliminaryHolds } : {}),
      verificationIssues: [
        ...new Set([
          ...readiness.verificationIssues,
          ...blockerIssues.map((issue) => (typeof issue === 'string' ? issue : issue.message)),
        ]),
      ],
    };
  }
}
