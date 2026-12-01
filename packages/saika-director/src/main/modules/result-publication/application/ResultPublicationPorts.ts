import type { PublicationRow } from '@/shared/ipc/contracts/resultPublication.contract';
import type { ResultScope } from '@/shared/ipc/contracts';

export interface ResultPublicationReadiness {
  readonly supported: boolean;
  readonly resultCount: number;
  readonly rows: PublicationRow[];
  readonly snapshotRevision: string | null;
  readonly approvalId: string | null;
  readonly approvalSnapshotRevision: string | null;
  readonly verificationIssues: readonly string[];
}

export interface IResultPublicationReadiness {
  getCurrent(eventId: string, resultScope: ResultScope): Promise<ResultPublicationReadiness>;
}

/** Independent operational holds that may block official publication without changing scoring. */
export interface IResultPublicationBlocker {
  getIssues(eventId: string, resultScope: ResultScope): readonly string[] | Promise<readonly string[]>;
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
