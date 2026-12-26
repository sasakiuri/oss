// SPDX-License-Identifier: Apache-2.0

import {
  knownScoringGaugeProfileId,
  knownTargetProfileId,
  type ScoringGaugeProfileId,
  type TargetScoringProfileId,
} from '@sasakiuri/saika-rules';
import { create } from 'zustand';

import type { CompetitionStateDto } from '@/shared/ipc/contracts';
import type { ScoringAcc } from '@/shared/ipc/schemas/common';
import type { Phase } from '@/shared/types/Phase';

import type { TargetControlRead } from '../policies/localProgressControls';

interface CompetitionState {
  targetControl: TargetControlRead;
  phase: Phase;
  stageIndex: number;
  seriesIndex: number;
  seriesShotCount: number;
  scored: boolean;
  remainingSeconds: number;
  totalSeconds: number;
  waitingForDirector: boolean;
  isTimerExpired: boolean;
  shotsPerSeries: number;
  acc: ScoringAcc;
  competitionId: string | null;
  /** The running interruption as the competition reports it. */
  interruption: CompetitionStateDto['interruption'];
  targetProfileId?: TargetScoringProfileId;
  scoringGaugeProfileId?: ScoringGaugeProfileId;
}

interface CompetitionActions {
  targetControlFailed: (competitionId: string) => void;
  setAthleteTargetControlPending: (pending: boolean) => void;
  /** Restores the competition main runs after startup, with its stored clock. */
  restore: (competition: CompetitionStateDto) => void;
  /** Applies the competition state main announced or answered; the clock follows its own events. */
  applySnapshot: (competition: CompetitionStateDto) => void;
  updateTimer: (remaining: number, total: number) => void;
  setTimerExpired: (expired: boolean) => void;
  resetCompetition: () => void;
}

/** The competition coordinates a response or a pending confirmation belongs to. */
interface CompetitionPosition {
  competitionId: string | null;
  phase: Phase;
  stageIndex: number;
  seriesIndex: number;
}

export function isSameCompetitionPosition(a: CompetitionPosition, b: CompetitionPosition): boolean {
  return (
    a.competitionId === b.competitionId &&
    a.phase === b.phase &&
    a.stageIndex === b.stageIndex &&
    a.seriesIndex === b.seriesIndex
  );
}

const initialState: CompetitionState = {
  targetControl: { status: 'unavailable', retryCompetitionId: null },
  phase: 'IDLE',
  stageIndex: 0,
  seriesIndex: 0,
  seriesShotCount: 0,
  scored: false,
  remainingSeconds: 0,
  totalSeconds: 0,
  waitingForDirector: false,
  isTimerExpired: false,
  shotsPerSeries: 10,
  acc: 'DECIMAL',
  competitionId: null,
  interruption: null,
  targetProfileId: undefined,
  scoringGaugeProfileId: undefined,
};

/** The store fields a competition state sets, apart from the clock and the Director wait. */
function competitionFields(competition: CompetitionStateDto) {
  return {
    competitionId: competition.id,
    phase: competition.phase,
    stageIndex: competition.currentStageIndex,
    seriesIndex: competition.currentSeriesIndex,
    seriesShotCount: competition.seriesShotCount,
    scored: competition.scored,
    shotsPerSeries: competition.shotsPerSeries,
    acc: competition.acc,
    interruption: competition.interruption,
    targetControl: { status: 'loaded', value: competition.athleteTargetControl } satisfies TargetControlRead,
    targetProfileId: knownTargetProfileId(competition.targetProfileId),
    scoringGaugeProfileId: knownScoringGaugeProfileId(competition.scoringGaugeProfileId),
  };
}

export const useCompetitionStore = create<CompetitionState & CompetitionActions>((set) => ({
  ...initialState,

  targetControlFailed: (retryCompetitionId) => set({ targetControl: { status: 'unavailable', retryCompetitionId } }),
  setAthleteTargetControlPending: (pending) =>
    set((state) => {
      const { targetControl } = state;
      const status = pending ? 'loading' : 'unavailable';
      if (targetControl.status === 'loaded' || targetControl.status === status) return state;
      return { targetControl: { status, retryCompetitionId: targetControl.retryCompetitionId } };
    }),

  restore: (competition) =>
    set({
      ...competitionFields(competition),
      remainingSeconds: competition.timer.remainingSeconds,
      totalSeconds: competition.timer.totalSeconds,
      isTimerExpired: competition.timer.isExpired,
      // Set only here: a Lane restarted between series waits for Director instead of showing a stale clock.
      waitingForDirector:
        competition.phase === 'SERIES_COMPLETE' &&
        competition.timer.running === false &&
        !competition.timer.isExpired &&
        !competition.interruption,
    }),

  applySnapshot: (competition) =>
    set((state) => {
      const newCompetition = state.competitionId !== competition.id;
      const samePosition =
        !newCompetition &&
        isSameCompetitionPosition(state, {
          competitionId: competition.id,
          phase: competition.phase,
          stageIndex: competition.currentStageIndex,
          seriesIndex: competition.currentSeriesIndex,
        });
      return {
        ...competitionFields(competition),
        // A new competition starts with a cleared clock; its ticks set it.
        ...(newCompetition ? { remainingSeconds: 0, totalSeconds: 0 } : {}),
        // Stored timers also read expired after a commanded end, so only the clock's own expiry shows zero, until
        // a series runs again.
        isTimerExpired: !newCompetition && !(competition.phase === 'ACTIVE' && !samePosition) && state.isTimerExpired,
        waitingForDirector: samePosition && state.waitingForDirector,
      };
    }),

  updateTimer: (remaining, total) => {
    set({ remainingSeconds: remaining, totalSeconds: total });
  },

  setTimerExpired: (expired) => {
    set({ isTimerExpired: expired });
  },

  resetCompetition: () => {
    set({ ...initialState });
  },
}));
