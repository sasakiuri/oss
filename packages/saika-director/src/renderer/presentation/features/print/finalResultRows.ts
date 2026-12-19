import type { FinalRankedResultDto, LaneControlDto } from '@/shared/ipc/contracts';

import { calculateCurrentRanks } from '../shared/scoring';

const FIRST_STAGE_SHOTS = 10;
export const FINAL_PAIRS = Array.from({ length: 7 }, (_, index) => ({
  offset: index * 2,
  lastShot: FIRST_STAGE_SHOTS + (index + 1) * 2,
  seriesIndex: index + 2,
}));

/** Live rows lack the adjustments, series details and classifications of confirmed results. */
export type FinalResultData = Pick<
  FinalRankedResultDto,
  | 'rank'
  | 'firingPointNumber'
  | 'playerName'
  | 'affiliation'
  | 'stage1Shots'
  | 'stage1Total'
  | 'stage2Shots'
  | 'stage2Total'
  | 'totalScore'
  | 'eliminatedAtShot'
  | 'remarks'
> &
  Partial<
    Pick<
      FinalRankedResultDto,
      'seriesScores' | 'seriesShotCounts' | 'scoreAdjustment' | 'classificationCode' | 'placementReviewRequired'
    >
  >;

/** The live Final standings of the given Lanes, ranked as the boards rank them, as printed rows. */
export function liveFinalResultRows(lanes: LaneControlDto[], laneIds: readonly string[]): FinalResultData[] {
  const filteredLanes = lanes.filter((lane) => laneIds.includes(lane.id));

  const laneData = filteredLanes.map((lane) => ({
    id: lane.id,
    channel: lane.channel,
    playerName: lane.player?.name ?? 'Unregistered',
    affiliation: lane.player?.affiliation ?? '-',
    stage1Shots: lane.matchShots.slice(0, FIRST_STAGE_SHOTS),
    stage2Shots: lane.matchShots.slice(FIRST_STAGE_SHOTS),
    stage1Total: lane.stage1Total,
    stage2Total: lane.stage2Total,
    totalScore: lane.totalScore,
    eliminated: lane.eliminated,
    eliminationRank: lane.eliminationRank,
  }));

  const ranks = calculateCurrentRanks(laneData);

  return laneData.map((lane) => ({
    rank: ranks.get(lane.id) ?? 99,
    firingPointNumber: lane.channel,
    playerName: lane.playerName,
    affiliation: lane.affiliation,
    stage1Shots: lane.stage1Shots,
    stage1Total: lane.stage1Total,
    stage2Shots: lane.stage2Shots,
    stage2Total: lane.stage2Total,
    totalScore: lane.totalScore,
    eliminatedAtShot: lane.eliminated ? FIRST_STAGE_SHOTS + lane.stage2Shots.length : undefined,
    remarks: lane.eliminated ? `E${FIRST_STAGE_SHOTS + lane.stage2Shots.length}` : '',
  }));
}
