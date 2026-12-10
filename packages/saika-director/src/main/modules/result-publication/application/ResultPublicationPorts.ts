import type { PublicationRow } from '@/shared/ipc/contracts/resultPublication.contract';
import type { ResultScope } from '@/shared/ipc/contracts';

export interface ResultPublicationReadiness {
  readonly supported: boolean;
  readonly resultCount: number;
  readonly rows: PublicationRow[];
  readonly snapshotRevision: string | null;
  readonly approvalId: string | null;
  readonly approvalSnapshotRevision: string | null;
  readonly preliminaryHolds?: readonly string[];
  readonly verificationIssues: readonly string[];
}

export interface IResultPublicationReadiness {
  getCurrent(eventId: string, resultScope: ResultScope): Promise<ResultPublicationReadiness>;
}

type PublicationIssue = string | { readonly message: string; readonly blocksPreliminary: true };
/** Independent operational holds, including evidence required before the first posting. */
export interface IResultPublicationBlocker {
  getIssues(
    eventId: string,
    resultScope: ResultScope,
  ): readonly PublicationIssue[] | Promise<readonly PublicationIssue[]>;
}

export interface ResultPublicationPolicy {
  readonly scoreProtestWindowMs: number;
}

export interface IResultPublicationPolicyResolver {
  resolve(eventId: string, resultScope: ResultScope): Promise<ResultPublicationPolicy>;
}

export interface PublicationClock {
  now(): Date;
}
