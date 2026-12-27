// SPDX-License-Identifier: Apache-2.0
import type { LaneControlStateDto } from '@/renderer/presentation/features/boards/laneControlMapper';

/** A complete Lane state as main returns it; each case overrides the fields it reads. */
export function lane(overrides: Partial<LaneControlStateDto>): LaneControlStateDto {
  return {
    id: 'lane',
    channel: 1,
    player: null,
    phase: 'IDLE',
    unifiedPhase: 'IDLE',
    stageIndex: 0,
    seriesIndex: 0,
    roundType: 'Qualification',
    stageName: '',
    timer: null,
    preparationShots: [],
    matchShots: [],
    shootoffShots: [],
    eliminated: false,
    eliminationRank: null,
    totalScore: 0,
    stage1Total: 0,
    stage2Total: 0,
    seriesScores: [],
    recentShots: [],
    shotNumber: 0,
    lastScore: null,
    lastShotTime: null,
    remainingTime: 0,
    relayNumber: 1,
    ...overrides,
  };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
