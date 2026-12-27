// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { ISSF_2026_R3P_FINAL } from '../src';

const { main } = ISSF_2026_R3P_FINAL.capabilities.commands!.finalScript!;
const prefix = 'issf.2026.r3p-final.';
const ids = main.map(({ id }) => id.slice(prefix.length));

describe('50m Rifle 3 Positions Final commands', () => {
  it('waits thirty seconds before the first standing load, then waits for the official after every series', () => {
    const loads = main.filter(({ effect }) => effect.type === 'LOAD');
    expect(loads.map(({ timing }) => timing)).toEqual([
      { mode: 'AFTER_PREVIOUS', delaySeconds: 30 },
      ...Array(6).fill({ mode: 'MANUAL' }),
    ]);

    for (const [index, load] of loads.entries()) {
      const standing = index < 2;
      const target = standing
        ? { stageId: 'STANDING_SERIES', stageIndex: 2, seriesIndex: index }
        : { stageId: 'STANDING_SINGLE_SHOTS', stageIndex: 3, seriesIndex: index - 2 };
      const limits = standing
        ? { durationSeconds: 250, shotsPerParticipant: 5 }
        : { durationSeconds: 50, shotsPerParticipant: 1 };
      const start = main.indexOf(load) + 1;
      expect(load.effect).toMatchObject({ purpose: 'MATCH', participantSelection: 'ALL_ACTIVE', target });
      expect(main[start]).toMatchObject({
        timing: { mode: 'AFTER_PREVIOUS', delaySeconds: 5 },
        effect: { type: 'OPEN_FIRING', target, ...limits },
      });
      expect(main[start + 1]).toMatchObject({
        text: index === loads.length - 1 ? 'STOP ... UNLOAD' : 'STOP',
        timing: { mode: 'TIME_OR_ALL_SHOTS', ...limits },
        effect: { type: 'CLOSE_FIRING', target },
      });
    }
  });

  it('checks both rankings before the first single shot and clears the range before final results', () => {
    const lastSeries = ids.indexOf('stop-standing-series-2');
    expect(ids.slice(lastSeries, lastSeries + 6)).toEqual([
      'stop-standing-series-2',
      'commentary-standing-series-2',
      'checkpoint-30-rank-8',
      'checkpoint-30-rank-7',
      'safety-30',
      'load-shot-31',
    ]);
    expect(ids.slice(ids.indexOf('stop-shot-35'))).toEqual([
      'stop-shot-35',
      'checkpoint-35',
      'safety-35',
      'completion-clearance',
      'declare-results',
      'medallist-presentation',
    ]);
  });
});
