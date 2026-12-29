import type {
  CompetitionTypeStrategy,
  QualificationRankingInput,
  RankingShotEvidence,
} from '../CompetitionTypeStrategy';
import type { ResultFormat } from '../CompetitionTypeDefinition';
import { assessIssfQualificationComparison } from './IssfQualificationComparison';

const familyNameOrder = new Intl.Collator('en', { sensitivity: 'base', usage: 'sort' });

/**
 * ISSF-standard strategy for full-ring and decimal qualification formats.
 */
export class IssfStandardStrategy implements CompetitionTypeStrategy {
  readonly id = 'standard';

  compareResults(a: QualificationRankingInput, b: QualificationRankingInput, format: ResultFormat): number {
    return this.assessComparison(a, b, format).comparison;
  }

  assessComparison(a: QualificationRankingInput, b: QualificationRankingInput, format: ResultFormat) {
    return format.tieBreakPolicy
      ? assessIssfQualificationComparison(a, b, format)
      : { comparison: this.compareLegacyResults(a, b, format), issues: [] };
  }

  private compareLegacyResults(
    a: QualificationRankingInput,
    b: QualificationRankingInput,
    format: ResultFormat,
  ): number {
    if (a.totalScore !== b.totalScore) {
      return b.totalScore - a.totalScore;
    }

    // Without a declared tie-break policy retain local series boundaries and zero-fill absent scores.
    const left = completeEvidence(a, format.totalShots, 'innerTen');
    const right = left && completeEvidence(b, format.totalShots, 'innerTen');
    if (left && right) {
      const difference = countInnerTens(right) - countInnerTens(left);
      if (difference !== 0) return difference;
    }
    for (let end = format.totalSeries; end > 0; end--) {
      const index = Math.max(0, end - 1);
      const aScore = a.seriesScores[index] ?? 0;
      const bScore = b.seriesScores[index] ?? 0;
      if (aScore !== bScore) return bScore - aScore;
    }
    const rings = compareLocalRings(a, b, format.totalShots);
    if (rings !== 0) return rings;
    return compareLocalDecimals(a, b, format.totalShots);
  }

  compareEqualResultsForDisplay(a: QualificationRankingInput, b: QualificationRankingInput): number {
    return familyNameOrder.compare(a.familyName ?? '', b.familyName ?? '');
  }
}

function completeEvidence(input: QualificationRankingInput, count: number, field: 'innerTen' | 'decimalScore') {
  const shots = input.rankingShots;
  if (shots !== undefined && shots.length >= count && shots.slice(0, count).every((shot) => shot[field] !== null))
    return shots;
  return undefined;
}

function countInnerTens(shots: readonly RankingShotEvidence[]): number {
  return shots.reduce((count, shot) => count + Number(shot.innerTen === true), 0);
}

function compareLocalRings(a: QualificationRankingInput, b: QualificationRankingInput, count: number): number {
  for (let i = count - 1; i >= 0; i--) {
    const aRing = a.rankingShots?.[i]?.ringScore ?? Math.floor(a.shots[i] ?? 0);
    const bRing = b.rankingShots?.[i]?.ringScore ?? Math.floor(b.shots[i] ?? 0);
    const ringDifference = bRing - aRing;
    if (ringDifference !== 0) return ringDifference;
    const aInnerTen = a.rankingShots?.[i]?.innerTen;
    const bInnerTen = b.rankingShots?.[i]?.innerTen;
    if (
      aRing === 10 &&
      aInnerTen !== null &&
      aInnerTen !== undefined &&
      bInnerTen !== null &&
      bInnerTen !== undefined
    ) {
      if (aInnerTen !== bInnerTen) return aInnerTen ? -1 : 1;
    }
  }

  return 0;
}

function compareLocalDecimals(a: QualificationRankingInput, b: QualificationRankingInput, count: number): number {
  const left = completeEvidence(a, count, 'decimalScore');
  if (!left) return 0;
  const right = completeEvidence(b, count, 'decimalScore');
  if (!right) return 0;
  for (let i = count - 1; i >= 0; i--) {
    const aDecimal = left[i]!.decimalScore!;
    const bDecimal = right[i]!.decimalScore!;
    if (aDecimal !== bDecimal) return bDecimal - aDecimal;
  }
  return 0;
}
