import type { QualificationResultProjection } from '@/main/modules/results';
import type {
  BookAwardRecord,
  BookCorrectionNotice,
  ResultsBookExportAttempt,
  ResultsBookWithdrawal,
  ResultScope,
} from '@/shared/ipc/contracts';
import type { RecordClaimEntryType } from '@/shared/recordClaimLifecycle';
import type {
  CHAMPIONSHIP_OFFICIAL_ROLES,
  RECORD_CODES,
  RECORD_RESULT_BASES,
} from '@/shared/ipc/contracts/resultsBooks.contract';
import type { OfficialSigningEvidence } from '../../official-signing';

export type ChampionshipOfficialRole = (typeof CHAMPIONSHIP_OFFICIAL_ROLES)[number];
export type RecordCode = (typeof RECORD_CODES)[number];
export type RecordResultBasis = (typeof RECORD_RESULT_BASES)[number];

export interface EligibleRecordMember {
  readonly participantId: string;
  readonly playerName: string;
  readonly familyName: string;
  readonly nationCode: string | null;
  readonly gender: string;
  readonly entryStatus: string;
  readonly scoreX10: number;
  readonly classificationCode: string | null;
  readonly decisionCount: number;
}

export interface ChampionshipOfficialEntry {
  readonly id: string;
  readonly championshipId: string;
  readonly operation: 'APPOINT' | 'REVOKE';
  readonly role: ChampionshipOfficialRole;
  readonly officialName: string;
  readonly officialActorId?: string | null;
  readonly organization: string | null;
  readonly statement: string;
  readonly recordedBy: string;
  readonly recordedAt: Date;
  readonly reversesEntryId: string | null;
}

export interface EligibleRecordResult {
  readonly eventId: string;
  readonly eventName: string;
  readonly resultScope: ResultScope;
  readonly resultId: string;
  readonly subjectKind: 'INDIVIDUAL' | 'TEAM' | 'MIXED_TEAM';
  readonly subjectId: string;
  readonly subjectName: string;
  readonly nationCode: string | null;
  readonly entryStatus: string;
  readonly scoreX10: number;
  readonly snapshotRevision: string;
  /** Immutable member evidence for aggregate record subjects. */
  readonly members?: readonly EligibleRecordMember[];
}

export interface RecordClaim {
  readonly id: string;
  readonly championshipId: string;
  readonly source: EligibleRecordResult;
  readonly code: RecordCode;
  readonly resultBasis: RecordResultBasis;
  readonly benchmarkScoreX10: number;
  readonly ruleReference: string;
  readonly claimedBy: string;
  readonly achievedAt: Date;
  readonly createdAt: Date;
}

export interface RecordClaimEntry {
  readonly id: string;
  readonly claimId: string;
  readonly type: RecordClaimEntryType;
  readonly statement: string;
  readonly officialName: string;
  readonly appointmentId: string | null;
  readonly reference: string | null;
  readonly recordedAt: Date;
}

export interface ResultsBookVersion {
  readonly id: string;
  readonly championshipId: string;
  readonly versionNumber: number;
  readonly sourceHash: string;
  readonly contentJson: string;
  readonly findings: readonly string[];
  readonly requiredSigners: readonly {
    appointmentId: string;
    role: ChampionshipOfficialRole;
    officialName: string;
    officialActorId?: string | null;
  }[];
  readonly createdBy: string;
  readonly createdAt: Date;
}

export interface ResultsBookPdfProof {
  readonly sha256: string;
  readonly rendererDigest: string;
  readonly reviewSavedAt: string | null;
  readonly officialName: string;
  readonly statement: string;
  readonly preparedAt: string;
}
export interface ResultsBookSummary extends Omit<ResultsBookVersion, 'contentJson'> {
  readonly pdfProof: ResultsBookPdfProof | null;
  readonly withdrawal: ResultsBookWithdrawal | null;
  readonly publicationStatus: 'CURRENT' | 'REVIEW_REQUIRED' | 'WITHDRAWN' | 'SUPERSEDED' | null;
  readonly awards: readonly BookAwardRecord[];
  readonly correctionNotices: readonly BookCorrectionNotice[];
  readonly exports: readonly ResultsBookExportAttempt[];
  readonly signatures: readonly ResultsBookSignature[];
  readonly finalizedAt: Date | null;
}

export interface ResultsBookSignature {
  readonly id: string;
  readonly bookId: string;
  readonly appointmentId: string;
  readonly role: ChampionshipOfficialRole;
  readonly officialName: string;
  readonly statement: string;
  readonly signedAt: Date;
  /** Absent only on records created before signing provenance was introduced. */
  readonly signingEvidence?: OfficialSigningEvidence | null;
}

export interface ResultsBookFinalization {
  readonly id: string;
  readonly bookId: string;
  readonly sourceHash: string;
  readonly statement: string;
  readonly officialName: string;
  readonly finalizedAt: Date;
  readonly pdfSha256: string | null;
}

export interface ResultsBookBuildResult {
  readonly content: Readonly<Record<string, unknown>>;
  readonly findings: readonly string[];
  readonly sourceHash: string;
}

export interface ResultsBookProjectedResult {
  readonly resultId: string;
  readonly participantId: string;
  readonly subjectKind: 'INDIVIDUAL' | 'MIXED_TEAM';
  readonly rank: number;
  readonly playerName: string;
  readonly affiliation: string;
  readonly totalScore: number;
  readonly classificationCode: 'DSQ' | 'DQB' | 'AD_DSQ' | null;
  readonly status: 'published' | 'confirmed';
}

export interface ResultsBookResultSnapshot {
  readonly qualification: readonly QualificationResultProjection[];
  readonly eventId: string;
  readonly resultScope: ResultScope;
  readonly snapshotRevision: string;
  readonly officialPublicationRevision: string | null;
  /** The Official revision is the current list, as result-publication judges it. */
  readonly officialCurrent: boolean;
  readonly publicationIssues: readonly string[];
  readonly results: readonly ResultsBookProjectedResult[];
}

/** Replaceable bridge to the current official result projection. */
export interface IResultsBookResultSnapshotSource {
  load(eventId: string, resultScope: ResultScope): ResultsBookResultSnapshot;
}

/** Optional provider of record candidates derived outside the individual result projection. */
export interface IResultsBookRecordCandidateSource {
  eligibleRecordResults(
    event: { id: string; name: string },
    snapshot: Pick<ResultsBookResultSnapshot, 'qualification' | 'snapshotRevision'>,
  ): readonly EligibleRecordResult[];
}

export interface ResultsBookQualificationTeamResult {
  readonly composition?: { readonly revision: number } | null;
  readonly rank: number;
  readonly teamId: string;
  readonly teamName: string;
  readonly nationCode: string | null;
  readonly eligible: boolean;
  readonly totalScore: number | null;
  readonly members: readonly {
    readonly participantId: string;
    readonly playerName: string;
    readonly familyName: string;
    readonly nationCode: string | null;
    readonly gender: string;
    readonly entryStatus: string;
    readonly totalScore: number | null;
    readonly classificationCode: string | null;
    readonly decisionCount: number;
  }[];
}

/** Narrow bridge to the existing official three-member Team projection. */
export interface IResultsBookQualificationTeamSource {
  getQualification(
    eventId: string,
    format: 'THREE_MEMBER',
    verified: readonly QualificationResultProjection[],
  ): readonly ResultsBookQualificationTeamResult[];
}

export interface IResultsBookSource {
  build(
    championshipId: string,
    officials: readonly ChampionshipOfficialEntry[],
    claims: readonly RecordClaim[],
  ): ResultsBookBuildResult;
  eligibleRecordResults(championshipId: string): readonly EligibleRecordResult[];
}
