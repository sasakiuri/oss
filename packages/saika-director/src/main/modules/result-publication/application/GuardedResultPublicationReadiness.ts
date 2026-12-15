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

  getCurrent(eventId: string, resultScope: ResultScope): ResultPublicationReadiness {
    return this.guard(eventId, resultScope, this.source.getCurrent(eventId, resultScope));
  }

  /** Adds the operational holds to a readiness read from the source. */
  guard(eventId: string, resultScope: ResultScope, readiness: ResultPublicationReadiness): ResultPublicationReadiness {
    const blockerIssues = this.blockers.flatMap((blocker) => blocker.getIssues(eventId, resultScope));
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
