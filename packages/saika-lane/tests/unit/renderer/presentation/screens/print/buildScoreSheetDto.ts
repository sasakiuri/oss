// SPDX-License-Identifier: Apache-2.0
import type { ScoreSheetDto } from '@/shared/ipc/contracts';

export function buildScoreSheetDto(overrides?: Partial<ScoreSheetDto>): ScoreSheetDto {
  return {
    sessionId: 'session-001',
    laneNumber: 3,
    relay: 0,
    playerName: 'Test Player',
    affiliation: 'Test Club',
    series: [
      {
        number: 1,
        total: 286,
        integerTotal: 27,
        shots: [
          { shotNumber: 1, value: 105, integerValue: 10, x: null, y: null },
          { shotNumber: 2, value: 98, integerValue: 9, x: null, y: null },
          { shotNumber: 3, value: 83, integerValue: 8, x: null, y: null },
        ],
      },
    ],
    totalScore: 286,
    totalIntegerScore: 27,
    disciplineName: '10m Air Rifle',
    discipline: 'AIR_RIFLE_10M',
    ...overrides,
  };
}
