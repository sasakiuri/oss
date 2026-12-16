import type { ResultScope } from '@/shared/ipc/contracts';
import type { IResultPublicationBlocker, ResultPublicationReadiness } from './ResultPublicationPorts';

/** The operational holds of the owning modules, each replaceable on its own, added to a readiness. */
export class PublicationHolds {
  constructor(private readonly blockers: readonly IResultPublicationBlocker[]) {}

  /** Adds the operational holds to a readiness read from the verification. */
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
