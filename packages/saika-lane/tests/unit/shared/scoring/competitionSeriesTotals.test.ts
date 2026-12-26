// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { competitionSeriesTotals } from '@/shared/scoring/competitionSeriesTotals';

describe('competitionSeriesTotals', () => {
  it('adds the scores of each series in the order the series first appear', () => {
    expect(
      competitionSeriesTotals([
        { score: 105, stageIndex: 1, seriesIndex: 0 },
        { score: 98, stageIndex: 1, seriesIndex: 1 },
        { score: 101, stageIndex: 1, seriesIndex: 0 },
        { score: 100, stageIndex: 2, seriesIndex: 0 },
      ]),
    ).toEqual([
      { stageIndex: 1, seriesIndex: 0, total: 206 },
      { stageIndex: 1, seriesIndex: 1, total: 98 },
      { stageIndex: 2, seriesIndex: 0, total: 100 },
    ]);
  });

  it('returns no totals without scores', () => {
    expect(competitionSeriesTotals([])).toEqual([]);
  });
});
