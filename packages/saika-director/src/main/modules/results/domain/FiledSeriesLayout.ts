import {
  getAvailableSeriesShotCounts,
  getMatchSeriesShotCounts,
  getSeriesIndexForShot,
  type CompetitionTypeDefinition,
} from '@/shared/competitionTypes';

import type { FinalResult } from './FinalResult';
import { declaredQualificationSeries } from './QualificationScoreLayout';
import type { Result } from './Result';

/**
 * The series of a filed Qualification result. A row that holds the series its definition declares is read in them,
 * and an older row whose shots split evenly over its series totals in those even series. Any other row is
 * irregular: readers show it in series of the rounded-up size, and nothing may correct or replace one of its series.
 */
export type QualificationSeriesLayout =
  | { readonly irregular: false; readonly seriesShotCounts: readonly number[] }
  | {
      readonly irregular: true;
      /** The even share of shots per series, which is not a whole positive number. */
      readonly evenShare: number;
      /** The series size it is read in: the even share rounded up, at least one shot. */
      readonly readShotsPerSeries: number;
    };

export function qualificationSeriesLayout(
  result: Pick<Result, 'shots' | 'seriesScores'>,
  definition: CompetitionTypeDefinition,
): QualificationSeriesLayout {
  const shotCount = result.shots.length;
  const seriesCount = result.seriesScores.length;
  const declared = declaredQualificationSeries(definition).map((series) => series.shots);
  if (
    declared.length === seriesCount &&
    declared.every((shots) => Number.isInteger(shots) && shots > 0) &&
    declared.reduce((sum, shots) => sum + shots, 0) === shotCount
  ) {
    return { irregular: false, seriesShotCounts: declared };
  }
  const evenShare = shotCount / seriesCount;
  if (Number.isInteger(evenShare) && evenShare > 0) {
    return { irregular: false, seriesShotCounts: result.seriesScores.map(() => evenShare) };
  }
  return {
    irregular: true,
    evenShare,
    readShotsPerSeries: Math.max(1, Math.ceil(shotCount / Math.max(1, seriesCount))),
  };
}

/** The series of a filed Final result: the definition's match series, as far as the result holds shots. */
export function finalSeriesLayout(
  definition: CompetitionTypeDefinition,
  result: Pick<FinalResult, 'stage1Shots' | 'stage2Shots'>,
): number[] {
  return getAvailableSeriesShotCounts(
    getMatchSeriesShotCounts(definition),
    result.stage1Shots.length + result.stage2Shots.length,
  );
}

/** The series a shot belongs to in a series layout. */
export function seriesIndexOfShot(seriesShotCounts: readonly number[], shotIndex: number): number {
  const index = getSeriesIndexForShot(seriesShotCounts, shotIndex);
  if (index === null) throw new Error('Shot does not belong to the source series layout');
  return index;
}
