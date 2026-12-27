// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { Channel } from '@/main/modules/lane-control/domain/Channel';
import { LaneControl, type LaneControlSnapshot } from '@/main/modules/lane-control/domain/LaneControl';
import { QUALIFICATION_CONFIG } from '../../../helpers/testConfigs';

const preparation = QUALIFICATION_CONFIG.stages[0]!;
const match = QUALIFICATION_CONFIG.stages[1]!;
const config = {
  ...QUALIFICATION_CONFIG,
  stages: [
    preparation,
    { ...match, series: [{ shots: 2 }, { shots: 1 }] },
    preparation,
    { ...match, series: [{ shots: 1 }, { shots: 2 }, { shots: 1 }] },
  ],
};

function project(overrides: Partial<LaneControlSnapshot> = {}) {
  const initial = LaneControl.create('lane-1', Channel.create(1), config);
  return LaneControl.fromSnapshot({
    ...initial.toSnapshot(),
    phase: 'ACTIVE',
    stageIndex: 3,
    seriesIndex: 1,
    matchShotsAtSeriesStart: 4,
    preparationShots: [
      { shotNumber: 1, seriesNumber: 1, score: 8.2 },
      { shotNumber: 2, seriesNumber: 1, score: 9.1 },
    ],
    matchShots: [
      { shotNumber: 1, seriesNumber: 1, score: 10.2 },
      { shotNumber: 2, seriesNumber: 1, score: 0, disposition: 'MISS' },
      { shotNumber: 3, seriesNumber: 2, score: 9.9 },
      { shotNumber: 4, seriesNumber: 3, score: 8.1 },
      { shotNumber: 5, seriesNumber: 4, score: 10.5 },
    ],
    ...overrides,
  });
}

describe('LaneControl score projections', () => {
  it('uses configured slot widths across preparation breaks, misses and partial series', () => {
    const lane = project();
    expect(lane.stage1Shots.map((shot) => shot.score.value)).toEqual([10.2, 0, 9.9]);
    expect(lane.stage2Shots.map((shot) => shot.score.value)).toEqual([8.1, 10.5]);
    expect(lane.getSeriesScores(1, 0)).toEqual([10.2, 0]);
    expect(lane.stage1Total).toBe(20.1);
    expect(lane.stage2Total).toBe(18.6);
    expect(lane.getStageTotal(3)).toBe(18.6);
    expect(lane.totalScore).toBe(38.7);
    expect(lane.getStageSeriesScores(3)).toEqual([8.1, 10.5, 0]);
    expect(lane.seriesScores).toEqual([10.2, 9.9, 8.1, 10.5, 0]);
    expect(lane.displaySeriesScores).toEqual(lane.seriesScores);
    expect(lane.currentSeriesShotCount).toBe(1);
    expect(lane.recentShots).toEqual([10.5]);
    expect(lane.displaySeriesWindow).toEqual(lane.recentShots);
  });

  it('shows sighting shots only during active preparation without changing the match result', () => {
    const lane = project({ stageIndex: 2, seriesIndex: 0 });
    expect(lane.lastScore).toBe(9.1);
    expect(lane.displayShotCount).toBe(2);
    expect(lane.displayTotalScore).toBe(17.3);
    expect(lane.displaySeriesScores).toEqual([17.3, 0, 0, 0, 0]);
    expect(lane.displaySeriesWindow).toEqual([8.2, 9.1]);
    expect(lane.recentShots).toEqual([]);
    expect(lane.totalScore).toBe(38.7);
    expect(lane.getStageTotal(2)).toBe(0);
    expect(lane.getStageSeriesScores(2)).toEqual([]);
    expect(lane.getSeriesScores(2, 0)).toEqual([]);

    const stopped = project({ stageIndex: 2, seriesIndex: 0, phase: 'IDLE' });
    expect(stopped.lastScore).toBe(10.5);
    expect(stopped.displaySeriesWindow).toEqual([10.2, 0, 9.9, 8.1, 10.5]);
    expect(stopped.displayTotalScore).toBe(stopped.totalScore);
  });

  it('keeps the active display empty until a new sighting shot arrives', () => {
    const lane = project({ stageIndex: 2, seriesIndex: 0, preparationShots: [] });
    expect(lane.lastScore).toBeNull();
    expect(lane.displayShotCount).toBe(0);
    expect(lane.displaySeriesWindow).toEqual([]);
    expect(lane.matchShots).toHaveLength(5);
  });

  it('returns independent lists and empty values for the unconfigured next stage or series', () => {
    const lane = project({ config: { ...config, stages: config.stages.slice(0, 2) }, stageIndex: 1, seriesIndex: 2 });
    lane.displayShots.pop();
    lane.allMatchShots.pop();
    lane.stage1Shots.pop();
    expect(lane.displayShotCount).toBe(5);
    expect(lane.allMatchShots).toHaveLength(5);
    expect(lane.stage1Shots).toHaveLength(3);
    expect(lane.stage2Shots).toEqual([]);
    expect(lane.stage2Total).toBe(0);
    expect(lane.getStageTotal(2)).toBe(0);
    expect(lane.getSeriesScores(1, 2)).toEqual([]);
    expect(lane.recentShots).toEqual([]);
    expect(lane.displaySeriesWindow).toEqual([10.2, 0, 9.9, 8.1, 10.5]);
  });
});
