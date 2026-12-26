// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { selectVistaClock } from '@/main/modules/vista/application/selectVistaClock';

const input = {
  shootOff: null,
  previous: null,
  finished: false,
  sampledClock: { running: true, remainingMs: 5000, sampledAt: 2000, generation: 1 },
  interruption: {
    status: 'PAUSED' as const,
    interruptionId: 'pause',
    capturedRemainingSeconds: 2,
    capturedAt: new Date(1000),
  },
  revision: 4,
  label: 'Final',
  bootId: 'boot',
  now: 2000,
};
const shootOff = {
  competitionId: 'event',
  runId: 'round',
  iteration: 2,
  timerStartAt: new Date(2000).toISOString(),
  timerDurationSeconds: 5,
  shotsPerLane: 1,
  status: 'OPEN' as const,
  recordedShotIds: [],
};

describe('Lane Vista clock selection', () => {
  it.each([
    [1999, 'stopped', 5000, 2000],
    [2000, 'running', 5000, 2000],
    [6999, 'running', 5000, 2000],
    [7000, 'expired', 0, 7000],
  ] as const)('prioritizes the shoot-off at %i', (now, state, remainingMs, sampledAt) => {
    expect(selectVistaClock({ ...input, shootOff, now })).toEqual({
      generation: 'round:2',
      revision: 4,
      label: 'Shoot-off',
      state,
      remainingMs,
      sampledAt,
    });
  });
  it('shows no clock when the shoot-off is complete', () => {
    expect(selectVistaClock({ ...input, shootOff: { ...shootOff, status: 'COMPLETE' } })).toBeNull();
  });
  it('prefers live samples to interruption time, except a running timer after completion', () => {
    const live = selectVistaClock(input);
    expect(live).toMatchObject({ generation: 'boot:1', remainingMs: 5000, state: 'running' });
    const paused = selectVistaClock({ ...input, sampledClock: null });
    expect(paused).toMatchObject({ generation: 'pause', remainingMs: 2000, state: 'stopped' });
    expect(selectVistaClock({ ...input, finished: true, interruption: null, previous: live })).toBeNull();
    expect(selectVistaClock({ ...input, finished: true, interruption: null, previous: paused })).toBe(paused);
  });
});
