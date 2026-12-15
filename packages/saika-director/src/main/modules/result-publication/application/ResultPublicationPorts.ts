import type { PublicationRow } from '@/shared/ipc/contracts/resultPublication.contract';
import type { ResultScope, ResultVerificationStatusDto } from '@/shared/ipc/contracts';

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

/** The current result list as verified, and the publication readiness derived from that one verification. */
export interface ResultListState {
  readonly verification: ResultVerificationStatusDto;
  readonly readiness: ResultPublicationReadiness;
}

export interface IResultListStateReader {
  read(eventId: string, resultScope: ResultScope): Promise<ResultListState>;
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
