// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from 'vitest';

import { isSameCompetitionPosition, useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import type { CompetitionStateDto } from '@/shared/ipc/contracts';

function snapshot(overrides: Partial<CompetitionStateDto> = {}): CompetitionStateDto {
  return {
    id: 'comp-1',
    sessionId: 'session-1',
    phase: 'ACTIVE',
    currentStageIndex: 1,
    currentSeriesIndex: 0,
    seriesShotCount: 0,
    timer: { remainingSeconds: 600, totalSeconds: 900, formattedRemaining: '10:00', isExpired: false },
    currentStageName: 'Match',
    scored: true,
    shotsPerSeries: 10,
    acc: 'DECIMAL',
    interruption: null,
    athleteTargetControl: null,
    effectiveMode: 'MATCH',
    ...overrides,
  };
}

describe('competitionStore', () => {
  beforeEach(() => {
    useCompetitionStore.getState().resetCompetition();
  });

  describe('initial state', () => {
    it('phase is IDLE', () => {
      const { phase } = useCompetitionStore.getState();
      expect(phase).toBe('IDLE');
    });

    it('stageIndex is 0', () => {
      const { stageIndex } = useCompetitionStore.getState();
      expect(stageIndex).toBe(0);
    });

    it('seriesIndex is 0', () => {
      const { seriesIndex } = useCompetitionStore.getState();
      expect(seriesIndex).toBe(0);
    });

    it('scored is false', () => {
      const { scored } = useCompetitionStore.getState();
      expect(scored).toBe(false);
    });

    it('remainingSeconds is 0', () => {
      const { remainingSeconds } = useCompetitionStore.getState();
      expect(remainingSeconds).toBe(0);
    });

    it('totalSeconds is 0', () => {
      const { totalSeconds } = useCompetitionStore.getState();
      expect(totalSeconds).toBe(0);
    });

    it('isTimerExpired is false', () => {
      const { isTimerExpired } = useCompetitionStore.getState();
      expect(isTimerExpired).toBe(false);
    });

    it('shotsPerSeries is 10', () => {
      const { shotsPerSeries } = useCompetitionStore.getState();
      expect(shotsPerSeries).toBe(10);
    });

    it('has no interruption', () => {
      expect(useCompetitionStore.getState().interruption).toBeNull();
    });
  });

  describe('updateTimer', () => {
    it('updates remaining and total', () => {
      const { updateTimer } = useCompetitionStore.getState();

      updateTimer(180, 300);

      const state = useCompetitionStore.getState();
      expect(state.remainingSeconds).toBe(180);
      expect(state.totalSeconds).toBe(300);
    });

    it('can update timer to 0', () => {
      const { updateTimer } = useCompetitionStore.getState();

      updateTimer(180, 300);
      updateTimer(0, 300);

      const state = useCompetitionStore.getState();
      expect(state.remainingSeconds).toBe(0);
    });

    it('phase is not changed when timer is updated', () => {
      const { applySnapshot, updateTimer } = useCompetitionStore.getState();

      applySnapshot(snapshot({ currentSeriesIndex: 2 }));
      updateTimer(60, 300);

      const state = useCompetitionStore.getState();
      expect(state.phase).toBe('ACTIVE');
      expect(state.stageIndex).toBe(1);
      expect(state.seriesIndex).toBe(2);
    });
  });

  describe('setTimerExpired', () => {
    it('can set timer expired state to true', () => {
      const { setTimerExpired } = useCompetitionStore.getState();

      setTimerExpired(true);

      const { isTimerExpired } = useCompetitionStore.getState();
      expect(isTimerExpired).toBe(true);
    });

    it('can set timer expired state to false', () => {
      const { setTimerExpired } = useCompetitionStore.getState();

      setTimerExpired(true);
      setTimerExpired(false);

      const { isTimerExpired } = useCompetitionStore.getState();
      expect(isTimerExpired).toBe(false);
    });
  });

  describe('applySnapshot', () => {
    it('takes the competition fields from the state and leaves the clock of the same competition to its ticks', () => {
      const { applySnapshot, updateTimer } = useCompetitionStore.getState();
      applySnapshot(snapshot());
      updateTimer(120, 300);

      applySnapshot(
        snapshot({
          phase: 'SERIES_COMPLETE',
          currentSeriesIndex: 4,
          seriesShotCount: 10,
          targetProfileId: 'ISSF_AIR_RIFLE_10M_2026',
          scoringGaugeProfileId: 'unknown-gauge',
        }),
      );

      expect(useCompetitionStore.getState()).toMatchObject({
        competitionId: 'comp-1',
        phase: 'SERIES_COMPLETE',
        stageIndex: 1,
        seriesIndex: 4,
        seriesShotCount: 10,
        scored: true,
        remainingSeconds: 120,
        totalSeconds: 300,
        targetControl: { status: 'loaded' },
        targetProfileId: 'ISSF_AIR_RIFLE_10M_2026',
        scoringGaugeProfileId: undefined,
      });
    });

    it('keeps the clock expiry until a series runs again and clears the clock for a new competition', () => {
      const { applySnapshot, setTimerExpired, updateTimer } = useCompetitionStore.getState();
      applySnapshot(snapshot());
      updateTimer(0, 900);
      setTimerExpired(true);
      applySnapshot(snapshot({ phase: 'SERIES_COMPLETE' }));
      expect(useCompetitionStore.getState().isTimerExpired).toBe(true);
      applySnapshot(snapshot({ phase: 'ACTIVE', currentSeriesIndex: 1 }));
      expect(useCompetitionStore.getState().isTimerExpired).toBe(false);

      // A stored timer also reads expired after a commanded stage end; only the clock's expiry shows zero.
      applySnapshot(snapshot({ phase: 'SERIES_COMPLETE', timer: { ...snapshot().timer, isExpired: true } }));
      expect(useCompetitionStore.getState().isTimerExpired).toBe(false);

      setTimerExpired(true);
      applySnapshot(snapshot({ id: 'comp-2', phase: 'IDLE' }));
      expect(useCompetitionStore.getState()).toMatchObject({
        competitionId: 'comp-2',
        isTimerExpired: false,
        remainingSeconds: 0,
        totalSeconds: 0,
      });
    });
  });

  describe('restore', () => {
    it.each([
      [false, true],
      [true, false],
    ])(
      'takes the stored clock and waits for Director between series when the clock is stopped (running=%s)',
      (running, waiting) => {
        useCompetitionStore
          .getState()
          .restore(snapshot({ phase: 'SERIES_COMPLETE', timer: { ...snapshot().timer, running } }));
        expect(useCompetitionStore.getState()).toMatchObject({
          remainingSeconds: 600,
          totalSeconds: 900,
          isTimerExpired: false,
          waitingForDirector: waiting,
        });
      },
    );
  });

  describe('resetCompetition', () => {
    it('resets all fields to initial values', () => {
      const { applySnapshot, updateTimer, setTimerExpired, resetCompetition } = useCompetitionStore.getState();

      applySnapshot(snapshot({ currentStageIndex: 2, currentSeriesIndex: 3, shotsPerSeries: 5 }));
      updateTimer(120, 300);
      setTimerExpired(true);

      resetCompetition();

      const state = useCompetitionStore.getState();
      expect(state.phase).toBe('IDLE');
      expect(state.stageIndex).toBe(0);
      expect(state.seriesIndex).toBe(0);
      expect(state.scored).toBe(false);
      expect(state.remainingSeconds).toBe(0);
      expect(state.totalSeconds).toBe(0);
      expect(state.isTimerExpired).toBe(false);
      expect(state.shotsPerSeries).toBe(10);
    });

    it('can reset multiple times without issues', () => {
      const { resetCompetition } = useCompetitionStore.getState();

      resetCompetition();
      resetCompetition();
      resetCompetition();

      const state = useCompetitionStore.getState();
      expect(state.phase).toBe('IDLE');
      expect(state.shotsPerSeries).toBe(10);
    });
  });
});

describe('isSameCompetitionPosition', () => {
  const position = { competitionId: 'comp-1', phase: 'ACTIVE' as const, stageIndex: 1, seriesIndex: 2 };

  it('compares the competition, phase, stage and series only', () => {
    expect(isSameCompetitionPosition(position, { ...position, scored: true } as typeof position)).toBe(true);
    expect(isSameCompetitionPosition(position, { ...position, competitionId: 'comp-2' })).toBe(false);
    expect(isSameCompetitionPosition(position, { ...position, phase: 'SERIES_COMPLETE' })).toBe(false);
    expect(isSameCompetitionPosition(position, { ...position, stageIndex: 2 })).toBe(false);
    expect(isSameCompetitionPosition(position, { ...position, seriesIndex: 3 })).toBe(false);
  });
});
