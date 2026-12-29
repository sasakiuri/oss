// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { AR60 } from '@/main/modules/competition/domain/competitionTypes';
import { planClockRecovery } from '@/main/startup/clockRecovery';

const active = CompetitionState.create('run', 'session', AR60.config)
  .startStage()
  .endStage()
  .advanceToNextStage()
  .startNextSeries();
const input: Parameters<typeof planClockRecovery>[0] = {
  active,
  clock: { competitionId: active.id, expiresAtMs: 3001, clockEpoch: 'boot', totalSeconds: 4500, stageTimerIndex: 1 },
  timedSeries: false,
  joined: true,
  interruption: null,
  externalStop: false,
  clockEpoch: 'boot',
  nowMs: 2000,
};
const pause = { status: 'PAUSED', restartHold: false, clockContinuityLost: false } as const;

describe('clock recovery precedence', () => {
  it('holds a joined expired series only when an interruption remains to reconcile', () => {
    const expired = { ...input, active: active.expireTimer() };
    expect(planClockRecovery(expired)).toEqual({ action: 'NONE' });
    expect(planClockRecovery({ ...expired, interruption: pause })).toEqual({
      action: 'HOLD',
      remainingSeconds: 2,
      verified: true,
    });
  });

  it('does not turn a stopped standalone run back into a running clock', () => {
    const standalone = { ...input, joined: false };
    expect(planClockRecovery(standalone)).toEqual({ action: 'RESTORE', clock: input.clock });
    expect(planClockRecovery({ ...standalone, interruption: pause })).toEqual({
      action: 'STOP',
      clearRestartHold: false,
    });
  });

  it('defers to the timed series owner instead of using an ordinary deadline from another boot', () => {
    const prior = { ...input, clockEpoch: 'new-boot' };
    expect(planClockRecovery(prior)).toEqual({
      action: 'HOLD',
      remainingSeconds: active.timer.remainingSeconds,
      verified: false,
      previousClock: input.clock,
    });
    expect(planClockRecovery({ ...prior, timedSeries: true })).toEqual({ action: 'NONE' });
    expect(planClockRecovery({ ...prior, timedSeries: true, interruption: pause })).toEqual({
      action: 'STOP',
      clearRestartHold: false,
    });
  });
});
