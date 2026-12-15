import type { ProjectedQualificationResult } from './ProjectedQualificationResult';
import { rankWithTies } from './rankWithTies';

/** Ranks competing results with ISSF ties; unranked entries follow with rank 0. */
export class QualificationRankingService {
  calculateRankings<T extends ProjectedQualificationResult>(results: readonly T[]) {
    return [
      ...rankWithTies(
        results.filter((item) => item.isRanked),
        {
          score: (result) => result.totalScore,
          compare: (left, right) => left.compareTo(right),
          displayOrder: (left, right) => left.compareEqualForDisplay(right),
          comparisonIssues: (left, right) => left.comparisonIssuesAgainst(right),
        },
      ).map(({ item, rank, issues }) => ({ result: item, rank, issues: [...issues] })),
      ...results.filter((item) => !item.isRanked).map((result) => ({ result, rank: 0, issues: [] as string[] })),
    ];
  }
}
