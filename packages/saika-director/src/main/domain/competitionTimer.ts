// SPDX-License-Identifier: Apache-2.0
import type {
  ActiveCompetitionTimer,
  CompetitionPhase,
  CompetitionStatePayload,
} from '@sasakiuri/saika-protocol/CompetitionState';

export type FiringPhase = Extract<CompetitionPhase, 'SIGHTING' | 'MATCH'>;

/** Lanes fire only in the SIGHTING and MATCH phases. */
export function isFiringPhase(phase: CompetitionPhase): phase is FiringPhase {
  return phase === 'SIGHTING' || phase === 'MATCH';
}

/**
 * The timer every joined Lane runs: the active timer of a firing phase. While a timer restart is pending,
 * only part of the Lanes may have applied it, so no timer is authoritative until the restart is confirmed.
 */
export function authoritativeTimer(
  state: Pick<CompetitionStatePayload, 'phase' | 'activeTimer' | 'pendingTimer'>,
): ActiveCompetitionTimer | null {
  if (!state.activeTimer || !isFiringPhase(state.phase) || state.pendingTimer?.action === 'timer-started') return null;
  return state.activeTimer;
}

/** Identifies one timer run: the same scope, start, duration and position are the same timer. */
export function timerKey(timer: ActiveCompetitionTimer): string {
  return [
    timer.timerScope,
    timer.timerStartAt,
    timer.timerDurationSeconds,
    timer.stageIndex,
    timer.seriesIndex ?? '',
  ].join(':');
}

/** Check before displaying a Final START and again immediately before command dispatch. */
export function assertSeriesTimerOpen(timer: ActiveCompetitionTimer): void {
  if (timerDeadlineMs(timer) <= Date.now()) throw new Error('The pending series timer has expired');
}

/** When the timer ends, in epoch milliseconds. */
export function timerDeadlineMs(timer: ActiveCompetitionTimer): number {
  return Date.parse(timer.timerStartAt) + timer.timerDurationSeconds * 1_000;
}
