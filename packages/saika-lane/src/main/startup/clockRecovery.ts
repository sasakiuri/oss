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

type ClockHold = { action: 'HOLD'; remainingSeconds: number; verified: boolean; previousClock?: SavedLaneClock };

type ClockRecovery =
  | { action: 'STOP'; clearRestartHold: boolean }
  | ClockHold
  | { action: 'RESTORE'; clock: SavedLaneClock }
  | { action: 'NONE' };

/** A completed Director stage can discard an ordinary restart hold, but never an official or clock-loss hold. */
function canStopCompletedStage({ active, joined, interruption }: ClockRecoveryInput, stopped: boolean): boolean {
  const complete =
    active.phase === 'SERIES_COMPLETE' && active.currentSeriesIndex + 1 >= active.currentStageConfig.series.length;
  if (!joined || !complete) return false;
  return interruption?.restartHold ? !interruption.clockContinuityLost : !stopped;
}

/** Resolve the time evidence for an ordinary, updatable clock before considering a standalone restart. */
function restartHold(
  { active, clock, clockEpoch, nowMs, joined, interruption }: ClockRecoveryInput,
  eligible: boolean,
): ClockHold | null {
  if (eligible && clock && clock.clockEpoch !== clockEpoch) {
    // A deadline from an earlier process cannot prove elapsed time, even for an independent Lane.
    return { action: 'HOLD', remainingSeconds: active.timer.remainingSeconds, verified: false, previousClock: clock };
  }
  if (!joined || (!eligible && !interruption)) return null;
  const remainingSeconds = clock
    ? Math.max(0, Math.ceil((clock.expiresAtMs - nowMs) / 1000))
    : active.timer.remainingSeconds;
  return { action: 'HOLD', remainingSeconds, verified: clock !== null };
}

/** Choose the ordinary clock's owner before any workflow or timer is restarted. */
export function planClockRecovery(input: ClockRecoveryInput): ClockRecovery {
  const { active, clock, interruption, joined, timedSeries } = input;
  if (input.externalStop) return { action: 'STOP', clearRestartHold: false };
  const stopped = isInterruptionStopped(interruption?.status);
  if (canStopCompletedStage(input, stopped)) {
    return { action: 'STOP', clearRestartHold: !!interruption?.restartHold };
  }

  const canUpdate = active.canUpdateTimer();
  const eligible = canUpdate && active.timer.totalSeconds > 0 && !active.timer.isExpired;
  if (canUpdate && !timedSeries) {
    const hold = restartHold(input, eligible);
    if (hold) return hold;
  }

  // Losing Director membership does not grant permission to resume a stopped run.
  if (stopped) return { action: 'STOP', clearRestartHold: false };
  if (!eligible || timedSeries || joined) return { action: 'NONE' };
  if (!clock)
    throw new Error('The running standalone clock has no saved deadline. Finish the saved run to start again.');
  return { action: 'RESTORE', clock };
}
