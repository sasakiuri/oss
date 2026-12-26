import type { ResultListProjections } from '@/main/modules/results';
import type { RankedResultDto, ResultScope } from '@/shared/ipc/contracts';

export interface VerificationEvidenceSummary {
  readonly expectedShots: number;
  readonly linkedShots: number;
  readonly independentDecimalShots: number;
  readonly innerTenClassifiedShots: number;
  readonly scoreConflicts: number;
}

/** Scope-neutral result shape consumed by the verification workflow. */
export interface VerifiableResult {
  readonly shotScores?: number[];
  readonly seriesScores?: number[];
  readonly resultId: string;
  /** The stored subject reference: the athlete's participant ID, or `TEAM:` and the team ID for a pair. */
  readonly participantId: string;
  /** Whether the result is an athlete's or a Mixed Team pair's. */
  readonly subjectKind: 'INDIVIDUAL' | 'MIXED_TEAM';
  /** The athlete's participant ID or the pair's team ID. */
  readonly subjectId: string;
  readonly revision: string;
  readonly rank: number;
  /** Qualification entry classification; null for Final and team result sources. */
  readonly entryStatus: RankedResultDto['entryStatus'] | null;
  readonly playerName: string;
  readonly affiliation: string;
  /** Qualification relay; null for Final result sources, whose results have no relay. */
  readonly relayNumber: number | null;
  readonly totalScore: number;
  readonly classificationCode: 'DSQ' | 'DQB' | 'AD_DSQ' | null;
  readonly decisionCount: number;
  readonly projectionIssues: readonly string[];
  /** Normalized workflow state. Final sources map completed placements to confirmed. */
  readonly status: 'published' | 'confirmed';
  readonly evidenceSummary: VerificationEvidenceSummary;
}

export interface ResultVerificationSourceSnapshot {
  readonly projections: ResultListProjections;
  readonly eventId: string;
  readonly resultScope: ResultScope;
  readonly configuredIndividualChecks: number;
  readonly configuredTeamChecks: number;
  readonly teamVerificationSupported: boolean;
  readonly requiredTeamChecks: number;
  readonly checkedTeamResults: number;
  readonly teamVerificationRunId: string | null;
  readonly teamSnapshotRevision: string | null;
  readonly sourceRevision: string | null;
  readonly results: readonly VerifiableResult[];
  readonly issues: readonly string[];
}

/** The same ranked subjects must be used for the RTS review and independent EST comparison. */
export function rankedVerificationResults<T extends { rank: number; classificationCode: string | null }>(
  results: readonly T[],
  count: number,
): T[] {
  return results
    .filter((result) => result.rank > 0 && result.classificationCode === null)
    .sort((left, right) => left.rank - right.rank)
    .slice(0, count);
}

export interface IResultVerificationSource {
  readonly resultScope: ResultScope;
  load(eventId: string): ResultVerificationSourceSnapshot;
}

export interface IResultVerificationSourceResolver {
  resolve(resultScope: ResultScope): IResultVerificationSource;
}

/** Explicit registry keeps adding a new result scope independent from the workflow service. */
export class ResultVerificationSourceRegistry implements IResultVerificationSourceResolver {
  private readonly sources: ReadonlyMap<ResultScope, IResultVerificationSource>;

  constructor(sources: readonly IResultVerificationSource[]) {
    const entries = sources.map((source) => [source.resultScope, source] as const);
    if (new Set(entries.map(([scope]) => scope)).size !== entries.length) {
      throw new Error('Result verification sources must have unique scopes');
    }
    this.sources = new Map(entries);
  }

  resolve(resultScope: ResultScope): IResultVerificationSource {
    const source = this.sources.get(resultScope);
    if (!source) throw new Error(`Result verification is not supported for ${resultScope}`);
    return source;
  }
}
