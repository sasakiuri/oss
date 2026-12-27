// SPDX-License-Identifier: Apache-2.0
import { boardService, laneControlService } from '@/renderer/services';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';

import { mapResponseToFinalBoardLaneData, mapResponseToLaneControlDto } from './laneControlMapper';
import type { FinalBoardLaneData, ShootoffState } from './types';
import { useBoardLaneData } from './useBoardLaneData';

async function loadLanes() {
  const response = await laneControlService.getAll();
  return response.success && Array.isArray(response.data) ? response.data : [];
}

async function loadTargets() {
  return (await loadLanes()).map(mapResponseToLaneControlDto);
}

export function useTargetBoardLanes(laneRange: BoardWindowConfig['laneRange'] = { from: 1, to: 6 }) {
  const { data, loading } = useBoardLaneData({
    loadFn: loadTargets,
    onTimerTick: (lanes, { laneId, remainingTime, phase }) =>
      lanes.map((lane) => (lane.id === laneId ? { ...lane, remainingTime, phase } : lane)),
  });
  const displayLanes = data
    .filter((lane) => lane.channel >= laneRange.from && lane.channel <= laneRange.to)
    .sort((a, b) => a.channel - b.channel)
    .slice(0, 8);
  return { displayLanes, laneRange, loading };
}

async function loadRankings() {
  const response = await boardService.getLiveRanking();
  return response.success && Array.isArray(response.data) ? response.data : [];
}

export function useRankingBoardLanes() {
  const { data: rankings, loading } = useBoardLaneData({ loadFn: loadRankings });
  const isCompetitionActive = rankings.some((r) => r.phase !== 'IDLE' && r.phase !== 'FINISHED');
  return { rankings, loading, isCompetitionActive };
}

const FINAL_BOARD_PATCH_FIELDS = [
  'unifiedPhase',
  'stageIndex',
  'seriesIndex',
  'eliminated',
  'totalScore',
  'stage1Total',
  'stage2Total',
  'shotNumber',
  'lastScore',
  'stageName',
  'eliminationRank',
] as const;

async function loadFinalists() {
  return (await loadLanes())
    .filter((lane) => lane.roundType === 'Final')
    .map(mapResponseToFinalBoardLaneData)
    .filter((lane) => lane.unifiedPhase !== 'IDLE' || lane.playerName !== 'Unregistered');
}

function updateTime(lanes: FinalBoardLaneData[], laneId: string, remainingTime: number) {
  return lanes.map((lane) => (lane.id === laneId ? { ...lane, remainingTime } : lane));
}

function stageName(first: FinalBoardLaneData | undefined) {
  if (!first || first.unifiedPhase === 'FINISHED') return 'Finished';
  if (first.unifiedPhase === 'IDLE') return 'Idle';
  return first.stageName || first.unifiedPhase;
}

function currentShootoff(active: FinalBoardLaneData[]): ShootoffState | undefined {
  const targets = active.filter((lane) => lane.unifiedPhase === 'SHOOTOFF');
  if (!targets.length) return undefined;
  return {
    targetLaneIds: targets.map((lane) => lane.id),
    currentRound: Math.max(...targets.map((lane) => lane.shootoffShots.length), 1),
  };
}

export function useFinalBoardLanes() {
  const { data: laneControls, loading } = useBoardLaneData({
    loadFn: loadFinalists,
    filterPatchFields: FINAL_BOARD_PATCH_FIELDS,
    onTimerTick: (lanes, event) => updateTime(lanes, event.laneId, event.remainingTime),
    onTimerExpired: (lanes, event) => updateTime(lanes, event.laneId, 0),
  });
  const active = laneControls.filter((lane) => !lane.eliminated);
  return {
    laneControls,
    loading,
    currentStageName: stageName(active[0]),
    remainingPlayersCount: active.length,
    shootoff: currentShootoff(active),
  };
}
