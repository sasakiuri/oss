import type { FinalRankedResultDto, LaneControlDto } from '@/shared/ipc/contracts';

import { getMatchSeriesShotCounts } from '@/shared/competitionTypes';
import { getLaneCompetitionDefinition } from '../shared/competition/supportedCompetitionTypes';
import { calculateCurrentRanks } from '../shared/scoring';

const FIRST_STAGE_SHOTS = 10;
export interface FinalColumn {
  stage: 1 | 2;
  offset: number;
  shots: number;
  lastShot: number;
}

export interface FinalLayout {
  columns: FinalColumn[];
  firstStageColumns: number;
  rows: number;
  paired: boolean;
}

/** Print individual series for three positions and 25 m, and two shots per elimination column for 24-shot Finals. */
export function finalLayout(eventType: string): FinalLayout {
  const definition =
    eventType === 'R3P_FINAL' || eventType === 'RFPM_FINAL' || eventType === 'P25_FINAL'
      ? getLaneCompetitionDefinition(eventType)
      : null;
  const firstStage = definition?.resultFormat.stage1Shots ?? FIRST_STAGE_SHOTS;
  const counts = definition ? getMatchSeriesShotCounts(definition) : [5, 5, 2, 2, 2, 2, 2, 2, 2];
  let lastShot = 0;
  const columns = counts.map((shots): FinalColumn => {
    const offset = lastShot;
    lastShot += shots;
    return { offset, shots, lastShot, stage: lastShot <= firstStage ? 1 : 2 };
  });
  return {
    columns,
    firstStageColumns: columns.filter((column) => column.stage === 1).length,
    rows: Math.max(...counts),
    paired: !definition,
  };
}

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
  const filteredLanes = lanes.filter((lane) => lane.roundType === 'Final' && laneIds.includes(lane.id));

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
