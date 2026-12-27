import type { ParticipantEntryStatus } from '@/main/modules/championship';
import type { ScoreDecisionProjection } from '@/main/modules/scoring-decisions';
import type {
  CompetitionTypeStrategy,
  QualificationRankingInput,
  RankingShotEvidence,
  ResultFormat,
} from '@/shared/competitionTypes';

import type { Result } from './Result';

type RankingInputs = Map<ProjectedQualificationResult, QualificationRankingInput>;
const defaultNameOrder = new Intl.Collator('en', { sensitivity: 'base', usage: 'sort' });

/** Read model that composes immutable source results with immutable official decisions. */
export class ProjectedQualificationResult {
  constructor(
    readonly source: Result,
    readonly projection: ScoreDecisionProjection,
    private readonly strategy: CompetitionTypeStrategy,
    private readonly format: ResultFormat,
    readonly entryStatus: ParticipantEntryStatus,
    private readonly sourceRankingShots: readonly RankingShotEvidence[],
    private readonly sourceShots: readonly number[] = source.shots,
    /** A unit hold keeps the filed values for every ranking and display read. */
    readonly held = false,
  ) {}

  get isRanked(): boolean {
    return this.entryStatus === 'COMPETING' && this.projection.classificationCode === null;
  }

  get totalScore(): number {
    return this.held ? this.source.totalScore : this.projection.totalScoreX10 / 10;
  }

  get seriesScores(): readonly number[] {
    return this.held ? this.source.seriesScores : this.projection.seriesScoresX10.map((score) => score / 10);
  }

  get shots(): readonly number[] {
    return this.held ? this.source.shots : this.projection.shotsX10.map((score) => score / 10);
  }

  get rankingShots(): readonly RankingShotEvidence[] {
    if (this.held) return this.sourceRankingShots;
    return this.sourceRankingShots.map((evidence, index) => {
      const originalShot = this.sourceShots[index] ?? 0;
      const projectedShot = (this.projection.shotsX10[index] ?? 0) / 10;
      if (projectedShot === originalShot) return evidence;
      return {
        ...evidence,
        ringScore: Math.floor(projectedShot),
        decimalScore: evidence.decimalScore === null ? null : projectedShot,
        innerTen: false,
      };
    });
  }

  compareTo(other: ProjectedQualificationResult, inputs?: RankingInputs): number {
    const thisRanked = this.isRanked;
    const otherRanked = other.isRanked;
    if (thisRanked !== otherRanked) return thisRanked ? -1 : 1;
    if (!thisRanked && !otherRanked) return 0;

    return this.strategy.compareResults(this.toRankingInput(inputs), other.toRankingInput(inputs), this.format);
  }

  compareEqualForDisplay(other: ProjectedQualificationResult, inputs?: RankingInputs): number {
    const left = this.toRankingInput(inputs);
    const right = other.toRankingInput(inputs);
    return (
      this.strategy.compareEqualResultsForDisplay?.(left, right) ??
      defaultNameOrder.compare(left.familyName ?? '', right.familyName ?? '')
    );
  }

  comparisonIssuesAgainst(other: ProjectedQualificationResult, inputs?: RankingInputs): readonly string[] {
    return (
      this.strategy.assessComparison?.(this.toRankingInput(inputs), other.toRankingInput(inputs), this.format).issues ??
      []
    );
  }

  private toRankingInput(inputs?: RankingInputs): QualificationRankingInput {
    const cached = inputs?.get(this);
    if (cached) return cached;
    const input = {
      totalScore: this.totalScore,
      seriesScores: this.seriesScores,
      shots: this.shots,
      rankingShots: this.rankingShots,
      familyName: this.source.familyName,
    };
    inputs?.set(this, input);
    return input;
  }
}
