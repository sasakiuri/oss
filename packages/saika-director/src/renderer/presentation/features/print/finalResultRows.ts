import type { LaneControlDto } from '@/shared/ipc/contracts';

import { calculateCurrentRanks } from '../shared/scoring';

/** One row of a printed Final result list. */
export interface FinalResultData {
  rank: number;
  firingPointNumber: number;
  playerName: string;
  affiliation: string;
  stage1Shots: number[];
  stage1Total: number;
  stage2Shots: number[];
  stage2Total: number;
  totalScore: number;
  seriesScores?: number[];
  seriesShotCounts?: number[];
  scoreAdjustment?: number;
  classificationCode?: 'DSQ' | 'DQB' | 'AD_DSQ' | null;
  placementReviewRequired?: boolean;
  eliminatedAtShot?: number;
  remarks: string;
}

/** The live Final standings of the given Lanes, ranked as the boards rank them, as printed rows. */
export function liveFinalResultRows(lanes: LaneControlDto[], laneIds: readonly string[]): FinalResultData[] {
  const filteredLanes = lanes.filter((lane) => laneIds.includes(lane.id));

  const laneData = filteredLanes.map((lane) => ({
    id: lane.id,
    channel: lane.channel,
    playerName: lane.player?.name ?? 'Unregistered',
    affiliation: lane.player?.affiliation ?? '-',
    stage1Shots: lane.matchShots.slice(0, 10),
    stage2Shots: lane.matchShots.slice(10),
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
    eliminatedAtShot: lane.eliminated ? 10 + lane.stage2Shots.length : undefined,
    remarks: lane.eliminated ? `E${10 + lane.stage2Shots.length}` : '',
  }));
}
