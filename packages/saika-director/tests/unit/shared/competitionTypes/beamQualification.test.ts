// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';

import { BP60 } from '@/shared/competitionTypes/definitions/BP60';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';

it.each([
  { event: BR60S, discipline: 'BEAM_RIFLE_10M', acc: 'DECIMAL', tieBreakPolicy: 'ISSF_DECIMAL_RIFLE' },
  { event: BP60, discipline: 'BEAM_PISTOL_10M', acc: 'RING', tieBreakPolicy: 'ISSF_FULL_RING' },
])(
  'keeps the local $event.id qualification independent of versioned Finals',
  ({ event, discipline, acc, tieBreakPolicy }) => {
    expect(event).not.toHaveProperty('rulePackId');
    expect(event).not.toHaveProperty('rulePackIdentity');
    expect(event.laneProtocol).toEqual({ discipline, acc });
    expect(event.resultFormat).toEqual({ totalShots: 60, totalSeries: 6, tieBreakPolicy });
    const { stages } = event.config;
    expect(stages).toHaveLength(2);
    expect(stages[0]).toEqual({
      name: 'Preparation',
      type: 'preparation',
      series: [{ shots: 0 }],
      timer: { mode: 'series', durationSec: 600 },
    });
    expect(stages[1]?.timer).toEqual({ mode: 'stage', durationSec: 2700 });
    expect(stages[1]?.series.map(({ shots }) => shots)).toEqual([10, 10, 10, 10, 10, 10]);
    expect(new Set(stages[1]?.series).size).toBe(6);
  },
);

it('retains the distinct display labels, precision and verification limits', () => {
  expect(BR60S.name).toBe('10m Beam Rifle 60 Shots Standing');
  expect(BR60S.displayHints.description).toBe('10m Beam Rifle Standing 60 Shots');
  expect(BP60.name).toBe('10m Beam Pistol 60 Shots');
  expect(BP60.displayHints.description).toBe(BP60.name);
  expect(BR60S.scoring).toEqual({ minScore: 0, maxScore: 109, precision: 1 });
  expect(BP60.scoring).toEqual({ minScore: 0, maxScore: 100, precision: 0 });
  expect(BR60S.config.stages).not.toBe(BP60.config.stages);
  for (const event of [BR60S, BP60]) {
    expect(event.resultVerification).toEqual({ topIndividualResults: 10, topTeamResults: 0 });
  }
});
