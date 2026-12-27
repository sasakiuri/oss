// SPDX-License-Identifier: Apache-2.0
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { SavedLaneClock } from '@/main/modules/competition/domain/ICompetitionTimer';
import { laneClockEpoch } from '@/main/shared-infra/clockEpoch';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';

const CLOCK_KEY = 'competitionClock';

/** The durable deadline is written when armed. Periodic ticks stay in memory. */
export class LaneClockStore {
  constructor(private readonly storage: Pick<ILocalStorage, 'get' | 'set' | 'delete'>) {}

  save(deadline: Omit<SavedLaneClock, 'clockEpoch' | 'sampledMonotonicNs'>): void {
    this.storage.set(CLOCK_KEY, {
      clockEpoch: laneClockEpoch,
      sampledMonotonicNs: process.hrtime.bigint().toString(),
      competitionId: deadline.competitionId,
      expiresAtMs: deadline.expiresAtMs,
      totalSeconds: deadline.totalSeconds,
      stageTimerIndex: deadline.stageTimerIndex,
    });
  }

  /** The aggregate owns eligibility; a saved deadline never makes a finished clock runnable. */
  readFor(state: CompetitionState | null): SavedLaneClock | null {
    const clock = this.storage.get<SavedLaneClock>(CLOCK_KEY);
    if (!clock) return null;
    if (
      !state ||
      clock.competitionId !== state.id ||
      !state.canUpdateTimer() ||
      state.timer.totalSeconds <= 0 ||
      state.timer.isExpired ||
      clock.stageTimerIndex !== state.scoredStageTimerIndex
    ) {
      this.clear();
      return null;
    }
    if (!Number.isFinite(clock.expiresAtMs) || !Number.isInteger(clock.totalSeconds) || clock.totalSeconds <= 0) {
      throw new Error('The saved competition clock is invalid');
    }
    return clock;
  }

  clear(): void {
    this.storage.delete(CLOCK_KEY);
  }
}
