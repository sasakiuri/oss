import type { ResultListProjections } from '@/main/modules/results';
import type { PublicationRow } from '@/shared/ipc/contracts/resultPublication.contract';
import type {
  ResultPublicationReviewSettingsDto,
  ResultScope,
  ResultVerificationStatusDto,
} from '@/shared/ipc/contracts';

import type { ResultPublicationStatus } from '../domain/ResultPublication';
import type { ResultPublicationEntry } from '../domain/ResultPublicationEntry';

export interface ResultPublicationView {
  readonly eventId: string;
  readonly resultScope: ResultScope;
  readonly status: ResultPublicationStatus;
  readonly preliminaryId: string | null;
  readonly publicationSnapshotRevision: string | null;
  readonly currentSnapshotRevision: string | null;
  readonly publicationCurrent: boolean;
  readonly referenceOnly?: true;
  readonly postedAt: Date | null;
  readonly protestEndsAt: Date | null;
  readonly openProtestReferences: readonly string[];
  readonly officialPublishedAt: Date | null;
  readonly approvalId: string | null;
  readonly canRegisterProtest: boolean;
  readonly canPublishOfficial: boolean;
  readonly issues: readonly string[];
  readonly currentRows: PublicationRow[];
  readonly history: readonly ResultPublicationEntry[];
}

/** Executes a synchronous projection against one database snapshot. */
export type ReadTransaction = <T>(read: () => T) => T;

/** Reads a list and any related records in a single synchronous snapshot. */
export interface ResultListSnapshot<Source> {
  withSnapshot<T>(read: (source: Source) => T): T;
}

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

export type PublicationReadinessSource = IResultPublicationReadiness & ResultListSnapshot<IResultPublicationReadiness>;

export interface IResultPublicationReadiness {
  getCurrent(eventId: string, resultScope: ResultScope): ResultPublicationReadiness;
}

/** The current result list as verified, and the publication readiness derived from that one verification. */
export interface VerifiedResultList {
  readonly projections: ResultListProjections;
  readonly verification: ResultVerificationStatusDto;
  readonly readiness: ResultPublicationReadiness;
}

export interface IVerifiedResultListReader {
  read(eventId: string, resultScope: ResultScope): VerifiedResultList;
}

/** The revision recorded as Official (published Qualification or declared Final) against the current list. */
export interface OfficialListState {
  /** The revision recorded as Official, or null while none is. */
  readonly revision: string | null;
  /** The current RTS approval is the one the Official record names. */
  readonly approvalCurrent: boolean;
  /** The recorded revision is the current, approved list and nothing holds it. */
  readonly current: boolean;
}

/** One read of the current result list: its verification, its readiness with the holds, and its Official state. */
export interface ResultListState extends VerifiedResultList {
  readonly official: OfficialListState;
}

export interface IResultListStateReader {
  read(eventId: string, resultScope: ResultScope): ResultListState;
}

type PublicationIssue = string | { readonly message: string; readonly blocksPreliminary: true };
/** Independent operational holds, including evidence required before the first posting. */
export interface IResultPublicationBlocker {
  getIssues(
    eventId: string,
    resultScope: ResultScope,
    settings: ResultPublicationReviewSettingsDto,
  ): readonly PublicationIssue[];
}

export interface ResultPublicationPolicy {
  readonly scoreProtestWindowMs: number;
}

export interface IResultPublicationPolicyResolver {
  resolve(eventId: string, resultScope: ResultScope): ResultPublicationPolicy;
}

export interface PublicationClock {
  now(): Date;
}
