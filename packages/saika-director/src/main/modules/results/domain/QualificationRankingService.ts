import type { QualificationRankingInput } from '@/shared/competitionTypes';

import type { ProjectedQualificationResult } from './ProjectedQualificationResult';
import { rankWithTies } from './rankWithTies';

/** Ranks competing results with ISSF ties; unranked entries follow with rank 0. */
export class QualificationRankingService {
  calculateRankings<T extends ProjectedQualificationResult>(results: readonly T[]) {
    // Only tied results need evidence. Share it across pairwise comparisons within this ranking.
    const inputs = new Map<ProjectedQualificationResult, QualificationRankingInput>();
    return [
      ...rankWithTies(
        results.filter((item) => item.isRanked),
        {
          score: (result) => result.totalScore,
          compare: (left, right) => left.compareTo(right, inputs),
          displayOrder: (left, right) => left.compareEqualForDisplay(right, inputs),
          comparisonIssues: (left, right) => left.comparisonIssuesAgainst(right, inputs),
        },
      ).map(({ item, rank, issues }) => ({ result: item, rank, issues: [...issues] })),
      ...results.filter((item) => !item.isRanked).map((result) => ({ result, rank: 0, issues: [] as string[] })),
    ];
  }
}
