// SPDX-License-Identifier: Apache-2.0
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { SavedLaneClock } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import { isInterruptionStopped } from '@/shared/types/LaneInterruptionStatus';

interface ClockRecoveryInput {
  active: Pick<CompetitionState, 'phase' | 'currentSeriesIndex' | 'currentStageConfig' | 'timer' | 'canUpdateTimer'>;
  interruption: Pick<LaneInterruptionRecord, 'status' | 'restartHold' | 'clockContinuityLost'> | null;
  clock: SavedLaneClock | null;
  timedSeries: boolean;
  joined: boolean;
  externalStop: boolean;
  clockEpoch: string;
  nowMs: number;
}

type ClockRecovery =
  | { action: 'STOP'; clearRestartHold: boolean }
  | { action: 'HOLD'; remainingSeconds: number; verified: boolean; previousClock?: SavedLaneClock }
  | { action: 'RESTORE'; clock: SavedLaneClock }
  | { action: 'NONE' };

/** Choose the ordinary clock's owner before any workflow or timer is restarted. */
export function planClockRecovery(input: ClockRecoveryInput): ClockRecovery {
  const { active, clock, interruption, joined, timedSeries } = input;
  if (input.externalStop) return { action: 'STOP', clearRestartHold: false };

  // A completed Director stage can discard an ordinary restart hold, but never an official or clock-loss hold.
  const stageComplete =
    active.phase === 'SERIES_COMPLETE' && active.currentSeriesIndex + 1 >= active.currentStageConfig.series.length;
  const stopped = isInterruptionStopped(interruption?.status);
  const officialPause = !interruption?.restartHold && stopped;
  const lostClock = interruption?.restartHold && interruption.clockContinuityLost;
  if (joined && stageComplete && !officialPause && !lostClock) {
    return { action: 'STOP', clearRestartHold: !!interruption?.restartHold };
  }

  const canUpdate = active.canUpdateTimer();
  const eligible = canUpdate && active.timer.totalSeconds > 0 && !active.timer.isExpired;
  if (!timedSeries && eligible && clock && clock.clockEpoch !== input.clockEpoch) {
    // A deadline from an earlier process cannot prove elapsed time, even for an independent Lane.
    return { action: 'HOLD', remainingSeconds: active.timer.remainingSeconds, verified: false, previousClock: clock };
  }
  if (joined && !timedSeries && canUpdate && (eligible || interruption)) {
    const remainingSeconds = clock
      ? Math.max(0, Math.ceil((clock.expiresAtMs - input.nowMs) / 1000))
      : active.timer.remainingSeconds;
    return { action: 'HOLD', remainingSeconds, verified: clock !== null };
  }

  // Losing Director membership does not grant permission to resume a stopped run.
  if (stopped) return { action: 'STOP', clearRestartHold: false };
  if (!eligible || timedSeries || joined) return { action: 'NONE' };
  if (!clock)
    throw new Error('The running standalone clock has no saved deadline. Finish the saved run to start again.');
  return { action: 'RESTORE', clock };
}
