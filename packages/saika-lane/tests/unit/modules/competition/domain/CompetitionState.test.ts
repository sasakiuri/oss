// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { RoundConfig } from '@/main/modules/competition/domain/CompetitionTypeDefinition';
import { BR60S, P25, R3P_FINAL, RPR60_ELIMINATION } from '@/main/modules/competition/domain/competitionTypes';
import { Timer } from '@/main/modules/competition/domain/Timer';
import { DomainError } from '@/main/shared-infra/errors/DomainError';

const TEST_CONFIG = BR60S.config;

function createIdleState(config: RoundConfig = TEST_CONFIG): CompetitionState {
  return CompetitionState.create('comp-1', 'session-1', config);
}

describe('CompetitionState aggregate root', () => {
  describe('create()', () => {
    it('is created in IDLE phase', () => {
      const state = createIdleState();
      expect(state.id).toBe('comp-1');
      expect(state.sessionId).toBe('session-1');
      expect(state.phase).toBe('IDLE');
      expect(state.currentStageIndex).toBe(0);
      expect(state.currentSeriesIndex).toBe(0);
      expect(state.seriesShotCount).toBe(0);
      expect(state.startedAt).toBeNull();
      expect(state.finishedAt).toBeNull();
    });

    it('initial timer is 0 seconds', () => {
      const state = createIdleState();
      expect(state.timer.remainingSeconds).toBe(0);
      expect(state.timer.totalSeconds).toBe(0);
    });
  });

  describe('currentStageConfig / currentSeriesConfig', () => {
    it('can get current stage config', () => {
      const state = createIdleState();
      expect(state.currentStageConfig.name).toBe('Sighting');
      expect(state.currentStageConfig.scored).toBe(false);
    });

    it('can get current series config', () => {
      const state = createIdleState();
      expect(state.currentSeriesConfig.maxShots).toBe(0); // unscored is unlimited
    });
  });

  describe('effective profiles', () => {
    const PROFILE_CONFIG: RoundConfig = {
      ...TEST_CONFIG,
      targetProfileId: 'ROUND_FACE',
      scoringGaugeProfileId: 'ROUND_GAUGE',
      stages: [
        { ...TEST_CONFIG.stages[0]!, targetProfileId: 'STAGE_FACE', scoringGaugeProfileId: 'STAGE_GAUGE' },
        TEST_CONFIG.stages[1]!,
      ],
    };

    it('prefer the current stage profiles', () => {
      const state = createIdleState(PROFILE_CONFIG);
      expect(state.effectiveTargetProfileId).toBe('STAGE_FACE');
      expect(state.effectiveScoringGaugeProfileId).toBe('STAGE_GAUGE');
    });

    it('fall back to the round profiles', () => {
      const state = CompetitionState.reconstruct({
        id: 'comp-1',
        sessionId: 'session-1',
        config: PROFILE_CONFIG,
        phase: 'ACTIVE',
        currentStageIndex: 1,
        currentSeriesIndex: 0,
        seriesShotCount: 0,
        timer: Timer.create(0),
        startedAt: null,
        finishedAt: null,
      });
      expect(state.effectiveTargetProfileId).toBe('ROUND_FACE');
      expect(state.effectiveScoringGaugeProfileId).toBe('ROUND_GAUGE');
    });

    it('are undefined when neither the stage nor the round defines one', () => {
      const state = createIdleState({ ...TEST_CONFIG, targetProfileId: undefined, scoringGaugeProfileId: undefined });
      expect(state.effectiveTargetProfileId).toBeUndefined();
      expect(state.effectiveScoringGaugeProfileId).toBeUndefined();
    });
  });

  describe('timedTargetProgram()', () => {
    it('finds a persisted program by id', () => {
      const state = createIdleState(P25.config);
      expect(state.timedTargetProgram('P25_MATCH_RAPID_3_7')).toMatchObject({
        id: 'P25_MATCH_RAPID_3_7',
        purpose: 'MATCH',
      });
    });

    it('returns undefined for an unknown or missing id, or without a timed-target capability', () => {
      const state = createIdleState(P25.config);
      expect(state.timedTargetProgram('UNKNOWN')).toBeUndefined();
      expect(state.timedTargetProgram(undefined)).toBeUndefined();
      expect(createIdleState().timedTargetProgram('P25_MATCH_RAPID_3_7')).toBeUndefined();
    });
  });

  describe('round', () => {
    it('reads the Rule Pack round', () => {
      expect(createIdleState(R3P_FINAL.config)).toMatchObject({ round: 'FINAL' });
      expect(createIdleState(P25.config)).toMatchObject({ round: 'QUALIFICATION' });
      expect(createIdleState(RPR60_ELIMINATION.config)).toMatchObject({ round: 'ELIMINATION' });
    });

    it('reads the round of a built-in type or an earlier save from its round name', () => {
      expect(createIdleState(BR60S.config).round).toBe('QUALIFICATION');
      const { round: _round, ...savedFinal } = R3P_FINAL.config;
      expect(createIdleState(savedFinal).round).toBe('FINAL');
      expect(createIdleState({ ...BR60S.config, name: 'Practice' }).round).toBeUndefined();
    });

    it('answers isFinal and isQualification by the round', () => {
      expect([
        createIdleState(R3P_FINAL.config).isFinal(),
        createIdleState(R3P_FINAL.config).isQualification(),
      ]).toEqual([true, false]);
      expect([createIdleState(BR60S.config).isFinal(), createIdleState(BR60S.config).isQualification()]).toEqual([
        false,
        true,
      ]);
      const elimination = createIdleState(RPR60_ELIMINATION.config);
      expect([elimination.isFinal(), elimination.isQualification()]).toEqual([false, false]);
    });
  });

  describe('comparePosition()', () => {
    const at = (stageIndex: number, seriesIndex: number): CompetitionState =>
      CompetitionState.reconstruct({
        id: 'comp-1',
        sessionId: 'session-1',
        config: P25.config,
        phase: 'ACTIVE',
        currentStageIndex: stageIndex,
        currentSeriesIndex: seriesIndex,
        seriesShotCount: 0,
        timer: Timer.create(0),
        startedAt: null,
        finishedAt: null,
      });

    it('is zero at the same position', () => {
      expect(at(1, 2).comparePosition(1, 2)).toBe(0);
    });

    it('orders by series within the same stage', () => {
      expect(at(1, 2).comparePosition(1, 4)).toBe(-2);
      expect(at(1, 4).comparePosition(1, 2)).toBe(2);
    });

    it('orders by stage before series', () => {
      expect(at(1, 5).comparePosition(2, 0)).toBe(-1);
      expect(at(2, 0).comparePosition(1, 5)).toBe(1);
    });
  });

  describe('nextPosition()', () => {
    const state = createIdleState(P25.config);

    it('moves to the next series of the same stage', () => {
      expect(state.nextPosition(1, 2)).toEqual({ stageIndex: 1, seriesIndex: 3 });
    });

    it('moves from the last series of a stage to the first series of the next stage', () => {
      expect(state.nextPosition(1, 5)).toEqual({ stageIndex: 2, seriesIndex: 0 });
      expect(state.nextPosition(0, 0)).toEqual({ stageIndex: 1, seriesIndex: 0 });
    });

    it('has no position after the last series of the round', () => {
      expect(state.nextPosition(2, 5)).toBeNull();
    });
  });

  describe('firstScoredStageIndex() / isSightingStage()', () => {
    const at = (stageIndex: number, config: RoundConfig = TEST_CONFIG): CompetitionState =>
      CompetitionState.reconstruct({ ...createIdleState(config), phase: 'ACTIVE', currentStageIndex: stageIndex });

    it('finds the first scored stage', () => {
      expect(createIdleState(TEST_CONFIG).firstScoredStageIndex()).toBe(1);
    });

    it('is in the sighting stage only before the first scored stage', () => {
      expect([at(0).isSightingStage(), at(1).isSightingStage()]).toEqual([true, false]);
    });

    it('has no sighting stage when no stage is scored', () => {
      const unscored = { ...TEST_CONFIG, stages: TEST_CONFIG.stages.map((stage) => ({ ...stage, scored: false })) };

      expect(createIdleState(unscored).firstScoredStageIndex()).toBe(-1);
      expect(at(0, unscored).isSightingStage()).toBe(false);
    });
  });

  describe('startStage()', () => {
    it('transitions IDLE → ACTIVE', () => {
      const state = createIdleState();
      const active = state.startStage();
      expect(active.phase).toBe('ACTIVE');
      expect(active.startedAt).not.toBeNull();
    });

    it('timer for the first stage is set', () => {
      const state = createIdleState();
      const active = state.startStage();
      expect(active.timer.remainingSeconds).toBe(600);
      expect(active.timer.totalSeconds).toBe(600);
    });

    it('throws error from ACTIVE phase', () => {
      const state = createIdleState().startStage();
      expect(() => state.startStage()).toThrow();
    });

    it('throws error from FINISHED phase', () => {
      const state = createIdleState().finish();
      expect(() => state.startStage()).toThrow();
    });

    it('original state is not modified', () => {
      const state = createIdleState();
      state.startStage();
      expect(state.phase).toBe('IDLE');
    });
  });

  describe('recordShotInSeries()', () => {
    it('shot count increments in ACTIVE phase', () => {
      const state = createIdleState().startStage();
      const recorded = state.recordShotInSeries();
      expect(recorded.seriesShotCount).toBe(1);
      expect(recorded.phase).toBe('ACTIVE'); // unscored is unlimited
    });

    it('does not transition to SERIES_COMPLETE when maxShots=0 (unlimited)', () => {
      let state = createIdleState().startStage();
      // unscored stage maxShots is 0
      for (let i = 0; i < 20; i++) {
        state = state.recordShotInSeries();
      }
      expect(state.phase).toBe('ACTIVE');
      expect(state.seriesShotCount).toBe(20);
    });

    it('transitions to SERIES_COMPLETE when maxShots is reached', () => {
      // advance to scored stage
      let state = createIdleState().startStage();
      state = state.expireTimer(); // → SERIES_COMPLETE
      state = state.advanceToNextStage(); // → STAGE_ENTERED (scored stage)
      state = state.startNextSeries(); // → ACTIVE

      // fire 10 shots
      for (let i = 0; i < 9; i++) {
        state = state.recordShotInSeries();
        expect(state.phase).toBe('ACTIVE');
      }
      state = state.recordShotInSeries(); // 10th shot
      expect(state.phase).toBe('SERIES_COMPLETE');
    });

    it('throws error from IDLE phase', () => {
      const state = createIdleState();
      expect(() => state.recordShotInSeries()).toThrow('Invalid phase transition: Cannot record shot in phase: IDLE');
    });

    it('advances automatically inside the 50m shared-time position block', () => {
      let state = createIdleState(R3P_FINAL.config).startStage().expireTimer().advanceToNextStage().startNextSeries();
      state = state.tickTimerBy(60);
      for (let i = 0; i < 10; i++) state = state.recordShotInSeries();
      expect(state).toMatchObject({ phase: 'ACTIVE', currentSeriesIndex: 1, seriesShotCount: 0 });
      expect(state.timer.remainingSeconds).toBe(1260);

      for (let i = 0; i < 10; i++) state = state.recordShotInSeries();
      expect(state).toMatchObject({ phase: 'ACTIVE', currentSeriesIndex: 2, seriesShotCount: 0 });
      expect(state.currentSeriesConfig).toMatchObject({
        maxShots: 0,
        purpose: 'POSITION_CHANGE_AND_SIGHTING',
      });
      expect(() => state.recordShotInSeries()).toThrow('POSITION_CHANGE_AND_SIGHTING');
    });

    it('keeps a 25m series active after five shots until its timed recording window closes', () => {
      let state = createIdleState(P25.config).startStage().expireTimer().advanceToNextStage().startNextSeries();

      for (let index = 0; index < 5; index += 1) state = state.recordShotInSeries();

      expect(state).toMatchObject({ phase: 'ACTIVE', seriesShotCount: 5 });
      expect(state.timer.totalSeconds).toBe(0);
      state = state.completeTimedTargetSeries('P25_MATCH_PRECISION_240');
      expect(state.phase).toBe('SERIES_COMPLETE');
    });

    it('completes an interrupted Qualification series only after explicit recovery adjudication', () => {
      let state = createIdleState(P25.config).startStage().expireTimer().advanceToNextStage().startNextSeries();
      state = state.recordShotInSeries().recordShotInSeries();

      const completed = state.applyQualificationRecovery({
        programId: 'P25_MATCH_PRECISION_240',
        treatment: 'COMPLETE_REMAINING_SHOTS',
        expectedRecordedShots: 2,
        authorizedShots: 3,
      });

      expect(completed.phase).toBe('SERIES_COMPLETE');
      expect(completed.seriesShotCount).toBe(5);
      expect(completed.timer.remainingSeconds).toBe(0);
    });

    it('settles a fully recorded Qualification series without adding recovery shots', () => {
      let state = createIdleState(P25.config).startStage().expireTimer().advanceToNextStage().startNextSeries();
      for (let index = 0; index < 5; index += 1) state = state.recordShotInSeries();

      const settled = state.keepRecordedQualificationSeries({
        programId: 'P25_MATCH_PRECISION_240',
        expectedRecordedShots: 5,
      });

      expect(settled).toMatchObject({ phase: 'SERIES_COMPLETE', seriesShotCount: 5 });
      expect(settled.timer.remainingSeconds).toBe(0);
      expect(
        settled.keepRecordedQualificationSeries({
          programId: 'P25_MATCH_PRECISION_240',
          expectedRecordedShots: 5,
        }),
      ).toBe(settled);
    });

    it('rejects a recovery result that does not fill the official series', () => {
      let state = createIdleState(P25.config).startStage().expireTimer().advanceToNextStage().startNextSeries();
      state = state.recordShotInSeries().recordShotInSeries();

      expect(() =>
        state.applyQualificationRecovery({
          programId: 'P25_MATCH_PRECISION_240',
          treatment: 'COMPLETE_REMAINING_SHOTS',
          expectedRecordedShots: 2,
          authorizedShots: 2,
        }),
      ).toThrow();
    });

    it('does not let an unrelated timed program close the current 25m series', () => {
      expect.assertions(2);
      const state = createIdleState(P25.config).startStage().expireTimer().advanceToNextStage().startNextSeries();

      try {
        state.completeTimedTargetSeries('P25_MATCH_RAPID_3_7');
        expect.fail('Expected an unrelated timed program to be rejected');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });
  });

  describe('expireTimer()', () => {
    it('transitions ACTIVE → SERIES_COMPLETE', () => {
      const state = createIdleState().startStage();
      const expired = state.expireTimer();
      expect(expired.phase).toBe('SERIES_COMPLETE');
    });

    it('timer becomes 0', () => {
      const state = createIdleState().startStage();
      const expired = state.expireTimer();
      expect(expired.timer.isExpired).toBe(true);
    });

    it('throws error from IDLE phase', () => {
      const state = createIdleState();
      expect(() => state.expireTimer()).toThrow();
    });
  });

  describe('startNextSeries()', () => {
    it('transitions SERIES_COMPLETE → ACTIVE', () => {
      const state = createIdleState().startStage().expireTimer();
      expect(state.phase).toBe('SERIES_COMPLETE');
      const next = state.startNextSeries();
      expect(next.phase).toBe('ACTIVE');
    });

    it('transitions SERIES_ENTERED → ACTIVE', () => {
      // after completing series 1 of scored stage, advancing to series 2
      let state = createIdleState().startStage();
      state = state.expireTimer();
      state = state.advanceToNextStage(); // STAGE_ENTERED (scored stage)
      state = state.startNextSeries(); // ACTIVE (series 0)
      for (let i = 0; i < 10; i++) {
        state = state.recordShotInSeries();
      }
      state = state.advanceToNextStage(); // SERIES_ENTERED (series 1)
      expect(state.phase).toBe('SERIES_ENTERED');
      const next = state.startNextSeries();
      expect(next.phase).toBe('ACTIVE');
    });

    it('retains a shared stage timer when entering the next series', () => {
      let state = createIdleState().startStage().expireTimer().advanceToNextStage().startNextSeries();
      state = state.tickTimerBy(123);
      for (let i = 0; i < 10; i++) state = state.recordShotInSeries();
      state = state.advanceToNextStage();

      const next = state.startNextSeries();
      expect(next.timer.remainingSeconds).toBe(2700 - 123);
      expect(next.timer.totalSeconds).toBe(2700);
    });

    it('transitions STAGE_ENTERED → ACTIVE', () => {
      let state = createIdleState().startStage();
      state = state.expireTimer(); // SERIES_COMPLETE
      state = state.advanceToNextStage(); // STAGE_ENTERED (scored stage)
      const next = state.startNextSeries();
      expect(next.phase).toBe('ACTIVE');
    });

    it('seriesShotCount is reset', () => {
      let state = createIdleState().startStage();
      state = state.recordShotInSeries();
      state = state.recordShotInSeries();
      state = state.expireTimer();
      const next = state.startNextSeries();
      expect(next.seriesShotCount).toBe(0);
    });

    it('throws error from IDLE phase', () => {
      const state = createIdleState();
      expect(() => state.startNextSeries()).toThrow();
    });

    it('throws error from ACTIVE phase', () => {
      const state = createIdleState().startStage();
      expect(() => state.startNextSeries()).toThrow();
    });
  });

  describe('advanceToNextStage()', () => {
    it('transitions to SERIES_ENTERED when next series exists within the stage', () => {
      // after completing series 1 of scored stage, advancing to series 2
      let state = createIdleState().startStage();
      state = state.expireTimer();
      state = state.advanceToNextStage(); // → scored stage
      state = state.startNextSeries();
      // fire 10 shots to reach SERIES_COMPLETE
      for (let i = 0; i < 10; i++) {
        state = state.recordShotInSeries();
      }
      expect(state.phase).toBe('SERIES_COMPLETE');
      const advanced = state.advanceToNextStage();
      expect(advanced.phase).toBe('SERIES_ENTERED');
      expect(advanced.currentSeriesIndex).toBe(1); // series 2
    });

    it('transitions to STAGE_ENTERED when next stage exists', () => {
      let state = createIdleState().startStage();
      state = state.expireTimer(); // SERIES_COMPLETE from unscored stage
      const advanced = state.advanceToNextStage();
      expect(advanced.phase).toBe('STAGE_ENTERED');
      expect(advanced.currentStageIndex).toBe(1); // scored stage
    });

    it('transitions to FINISHED when all stages are complete', () => {
      // complete all 6 series of scored stage
      let state = createIdleState().startStage();
      state = state.expireTimer();
      state = state.advanceToNextStage(); // → scored stage

      // consume 6 series × 10 shots
      for (let seriesIdx = 0; seriesIdx < 6; seriesIdx++) {
        state = state.startNextSeries();
        for (let shot = 0; shot < 10; shot++) {
          state = state.recordShotInSeries();
        }
        if (seriesIdx < 5) {
          state = state.advanceToNextStage(); // next series
        }
      }

      expect(state.phase).toBe('SERIES_COMPLETE');
      const finished = state.advanceToNextStage();
      expect(finished.phase).toBe('FINISHED');
      expect(finished.finishedAt).not.toBeNull();
    });

    it('throws error from ACTIVE phase', () => {
      const state = createIdleState().startStage();
      expect(() => state.advanceToNextStage()).toThrow();
    });
  });

  describe('finish()', () => {
    it('can transition to FINISHED from any phase', () => {
      const idle = createIdleState();
      expect(idle.finish().phase).toBe('FINISHED');

      const active = idle.startStage();
      expect(active.finish().phase).toBe('FINISHED');

      const complete = active.expireTimer();
      expect(complete.finish().phase).toBe('FINISHED');
    });

    it('finishedAt is set', () => {
      const state = createIdleState().finish();
      expect(state.finishedAt).not.toBeNull();
    });

    it('throws error from FINISHED phase', () => {
      const state = createIdleState().finish();
      expect(() => state.finish()).toThrow();
    });
  });

  describe('tickTimerBy()', () => {
    it('advances timer by n seconds', () => {
      const state = createIdleState().startStage();
      const ticked = state.tickTimerBy(10);
      expect(ticked.timer.remainingSeconds).toBe(590);
    });
  });

  describe('canAcceptShot()', () => {
    it('returns true in IDLE phase (training mode)', () => {
      const idle = createIdleState();
      expect(idle.canAcceptShot()).toBe(true);
    });

    it('returns true in ACTIVE phase', () => {
      const active = createIdleState().startStage();
      expect(active.canAcceptShot()).toBe(true);
    });

    it('returns false in SERIES_COMPLETE phase', () => {
      const complete = createIdleState().startStage().expireTimer();
      expect(complete.canAcceptShot()).toBe(false);
    });

    it('returns false in SERIES_ENTERED phase', () => {
      // after completing series 1 of scored stage
      let state = createIdleState().startStage().expireTimer().advanceToNextStage().startNextSeries();
      for (let i = 0; i < 10; i++) {
        state = state.recordShotInSeries();
      }
      const seriesEntered = state.advanceToNextStage();
      expect(seriesEntered.phase).toBe('SERIES_ENTERED');
      expect(seriesEntered.canAcceptShot()).toBe(false);
    });

    it('returns false in STAGE_ENTERED phase', () => {
      const stageEntered = createIdleState().startStage().expireTimer().advanceToNextStage();
      expect(stageEntered.canAcceptShot()).toBe(false);
    });

    it('returns false in FINISHED phase', () => {
      const finished = createIdleState().finish();
      expect(finished.canAcceptShot()).toBe(false);
    });
  });

  describe('reconstruct()', () => {
    it('can reconstruct with all properties specified', () => {
      const state = CompetitionState.reconstruct({
        id: 'comp-2',
        sessionId: 'session-2',
        config: TEST_CONFIG,
        phase: 'ACTIVE',
        currentStageIndex: 1,
        currentSeriesIndex: 2,
        seriesShotCount: 5,
        timer: Timer.create(300),
        startedAt: 1000,
        finishedAt: null,
      });
      expect(state.id).toBe('comp-2');
      expect(state.phase).toBe('ACTIVE');
      expect(state.currentStageIndex).toBe(1);
      expect(state.currentSeriesIndex).toBe(2);
      expect(state.seriesShotCount).toBe(5);
      expect(state.timer.remainingSeconds).toBe(300);
    });
  });

  describe('withSessionId()', () => {
    it('updates sessionId while retaining other state', () => {
      const state = createIdleState();
      const updated = state.withSessionId('new-session-id');
      expect(updated.sessionId).toBe('new-session-id');
      expect(updated.id).toBe(state.id);
      expect(updated.phase).toBe(state.phase);
      expect(updated.config).toBe(state.config);
    });

    it('original state sessionId is not changed', () => {
      const state = createIdleState();
      state.withSessionId('new-session-id');
      expect(state.sessionId).toBe('session-1');
    });
  });

  describe('restartStage()', () => {
    it('ACTIVE (unscored) → ACTIVE: timer reset, seriesShotCount=0', () => {
      let state = createIdleState().startStage();
      // record a few shots and advance the timer
      state = state.recordShotInSeries().recordShotInSeries().tickTimerBy(100);
      expect(state.seriesShotCount).toBe(2);
      expect(state.timer.remainingSeconds).toBe(500);

      const restarted = state.restartStage();
      expect(restarted.phase).toBe('ACTIVE');
      expect(restarted.seriesShotCount).toBe(0);
      expect(restarted.timer.remainingSeconds).toBe(600); // timer reset
      expect(restarted.currentStageIndex).toBe(0);
      expect(restarted.currentSeriesIndex).toBe(0);
    });

    it('throws error from ACTIVE (scored)', () => {
      expect.assertions(4);
      let state = createIdleState().startStage();
      state = state.expireTimer().advanceToNextStage().startNextSeries();
      expect(state.phase).toBe('ACTIVE');
      expect(state.currentStageConfig.scored).toBe(true);

      try {
        state.restartStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('throws error from IDLE', () => {
      expect.assertions(2);
      const state = createIdleState();
      try {
        state.restartStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('throws error from FINISHED', () => {
      expect.assertions(2);
      const state = createIdleState().finish();
      try {
        state.restartStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('COMPETITION_ALREADY_FINISHED');
      }
    });

    it('currentStageIndex is maintained for unscored stage at index > 0', () => {
      // 3-stage config: [unscored, scored(1series/1shot), unscored(300s timer)]
      const threeStageConfig: RoundConfig = {
        name: 'ThreeStageTest',
        shotsPerSeries: 10,
        acc: 'DECIMAL',
        stages: [
          {
            name: 'Sighting',
            scored: false,
            series: [{ maxShots: 0 }],
            timer: { durationSeconds: 600 },
            requiresNewSession: false,
          },
          {
            name: 'Match',
            scored: true,
            series: [{ maxShots: 1 }],
            timer: { durationSeconds: 2700 },
            requiresNewSession: true,
          },
          {
            name: 'Additional Sighting',
            scored: false,
            series: [{ maxShots: 0 }],
            timer: { durationSeconds: 300 },
            requiresNewSession: false,
          },
        ],
      };

      // IDLE → stage 0 (unscored) → endStage → advanceToNextStage → stage 1 (scored)
      let state = createIdleState(threeStageConfig).startStage();
      state = state.endStage().advanceToNextStage();
      expect(state.currentStageIndex).toBe(1);

      // stage 1: startNextSeries → recordShot (1 shot causes SERIES_COMPLETE) → advanceToNextStage → stage 2
      state = state.startNextSeries().recordShotInSeries();
      expect(state.phase).toBe('SERIES_COMPLETE');
      state = state.advanceToNextStage();
      expect(state.currentStageIndex).toBe(2);

      // stage 2 (unscored): startNextSeries → ACTIVE
      state = state.startNextSeries();
      expect(state.phase).toBe('ACTIVE');
      expect(state.currentStageConfig.scored).toBe(false);
      expect(state.currentStageConfig.name).toBe('Additional Sighting');

      // record shots and advance timer
      state = state.recordShotInSeries().recordShotInSeries().tickTimerBy(50);
      expect(state.seriesShotCount).toBe(2);
      expect(state.timer.remainingSeconds).toBe(250);

      // restartStage() keeps currentStageIndex at 2
      const restarted = state.restartStage();
      expect(restarted.currentStageIndex).toBe(2);
      expect(restarted.timer.remainingSeconds).toBe(300); // stages[2] timer
      expect(restarted.phase).toBe('ACTIVE');
      expect(restarted.currentSeriesIndex).toBe(0);
      expect(restarted.seriesShotCount).toBe(0);
    });
  });

  describe('resetToIdle()', () => {
    it('ACTIVE (unscored) → resets to IDLE', () => {
      let state = createIdleState().startStage();
      state = state.recordShotInSeries().recordShotInSeries().tickTimerBy(100);
      expect(state.phase).toBe('ACTIVE');
      expect(state.currentStageConfig.scored).toBe(false);

      const reset = state.resetToIdle();
      expect(reset.phase).toBe('IDLE');
      expect(reset.currentStageIndex).toBe(0);
      expect(reset.currentSeriesIndex).toBe(0);
      expect(reset.seriesShotCount).toBe(0);
      expect(reset.timer.remainingSeconds).toBe(0);
      expect(reset.timer.totalSeconds).toBe(0);
    });

    it('ACTIVE (scored) → resets to IDLE', () => {
      let state = createIdleState().startStage();
      state = state.expireTimer().advanceToNextStage().startNextSeries();
      expect(state.phase).toBe('ACTIVE');
      expect(state.currentStageConfig.scored).toBe(true);

      const reset = state.resetToIdle();
      expect(reset.phase).toBe('IDLE');
      expect(reset.currentStageIndex).toBe(0);
      expect(reset.currentSeriesIndex).toBe(0);
      expect(reset.seriesShotCount).toBe(0);
      expect(reset.timer.remainingSeconds).toBe(0);
    });

    it('throws error from IDLE', () => {
      expect.assertions(2);
      const state = createIdleState();
      try {
        state.resetToIdle();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('throws error from SERIES_COMPLETE', () => {
      expect.assertions(3);
      const state = createIdleState().startStage().expireTimer();
      expect(state.phase).toBe('SERIES_COMPLETE');
      try {
        state.resetToIdle();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('throws error from FINISHED', () => {
      expect.assertions(2);
      const state = createIdleState().finish();
      try {
        state.resetToIdle();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('COMPETITION_ALREADY_FINISHED');
      }
    });

    it('original state is not modified', () => {
      const state = createIdleState().startStage();
      state.resetToIdle();
      expect(state.phase).toBe('ACTIVE');
    });
  });

  describe('endStage()', () => {
    it('transitions ACTIVE (unscored) → SERIES_COMPLETE', () => {
      const state = createIdleState().startStage();
      expect(state.phase).toBe('ACTIVE');
      expect(state.currentStageConfig.scored).toBe(false);

      const ended = state.endStage();
      expect(ended.phase).toBe('SERIES_COMPLETE');
    });

    it('timer expires', () => {
      const state = createIdleState().startStage();
      expect(state.timer.isExpired).toBe(false);

      const ended = state.endStage();
      expect(ended.timer.isExpired).toBe(true);
    });

    it('throws error from ACTIVE (scored)', () => {
      expect.assertions(4);
      let state = createIdleState().startStage();
      state = state.expireTimer().advanceToNextStage().startNextSeries();
      expect(state.phase).toBe('ACTIVE');
      expect(state.currentStageConfig.scored).toBe(true);

      try {
        state.endStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('throws error from IDLE', () => {
      expect.assertions(2);
      const state = createIdleState();
      try {
        state.endStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('throws error from SERIES_COMPLETE', () => {
      expect.assertions(3);
      const state = createIdleState().startStage().expireTimer();
      expect(state.phase).toBe('SERIES_COMPLETE');
      try {
        state.endStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('throws error from FINISHED', () => {
      expect.assertions(2);
      const state = createIdleState().finish();
      try {
        state.endStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('COMPETITION_ALREADY_FINISHED');
      }
    });

    it('original state is not modified', () => {
      const state = createIdleState().startStage();
      state.endStage();
      expect(state.phase).toBe('ACTIVE');
    });
  });

  describe('rewindToStage()', () => {
    it('transitions SERIES_COMPLETE → ACTIVE (unscored)', () => {
      const state = createIdleState().startStage().expireTimer();
      expect(state.phase).toBe('SERIES_COMPLETE');

      const back = state.rewindToStage();
      expect(back.phase).toBe('ACTIVE');
      expect(back.currentStageConfig.scored).toBe(false);
    });

    it('transitions SERIES_ENTERED → ACTIVE (unscored)', () => {
      let state = createIdleState().startStage().expireTimer().advanceToNextStage().startNextSeries();
      for (let i = 0; i < 10; i++) {
        state = state.recordShotInSeries();
      }
      state = state.advanceToNextStage();
      expect(state.phase).toBe('SERIES_ENTERED');

      const back = state.rewindToStage();
      expect(back.phase).toBe('ACTIVE');
      expect(back.currentStageConfig.scored).toBe(false);
    });

    it('transitions STAGE_ENTERED → ACTIVE (unscored)', () => {
      let state = createIdleState().startStage();
      state = state.expireTimer().advanceToNextStage();
      expect(state.phase).toBe('STAGE_ENTERED');

      const back = state.rewindToStage();
      expect(back.phase).toBe('ACTIVE');
      expect(back.currentStageConfig.scored).toBe(false);
    });

    it('throws error from IDLE', () => {
      expect.assertions(2);
      const state = createIdleState();
      try {
        state.rewindToStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('transitions ACTIVE (scored) → ACTIVE (unscored)', () => {
      let state = createIdleState().startStage();
      state = state.expireTimer().advanceToNextStage().startNextSeries();
      expect(state.phase).toBe('ACTIVE');
      expect(state.currentStageConfig.scored).toBe(true);

      const back = state.rewindToStage();
      expect(back.phase).toBe('ACTIVE');
      expect(back.currentStageConfig.scored).toBe(false);
      expect(back.currentStageIndex).toBe(0);
      expect(back.currentSeriesIndex).toBe(0);
      expect(back.seriesShotCount).toBe(0);
      expect(back.timer.remainingSeconds).toBe(600);
    });

    it('rewindToStage succeeds from ACTIVE (unscored) as well', () => {
      const state = createIdleState().startStage();
      expect(state.phase).toBe('ACTIVE');
      expect(state.currentStageConfig.scored).toBe(false);

      const back = state.rewindToStage();
      expect(back.phase).toBe('ACTIVE');
      expect(back.currentStageConfig.scored).toBe(false);
    });

    it('throws error from FINISHED', () => {
      expect.assertions(2);
      const state = createIdleState().finish();
      try {
        state.rewindToStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('COMPETITION_ALREADY_FINISHED');
      }
    });

    it('stageIndex is reset to specified value', () => {
      let state = createIdleState().startStage();
      state = state.expireTimer().advanceToNextStage();
      expect(state.currentStageIndex).toBe(1);

      const back = state.rewindToStage(0);
      expect(back.currentStageIndex).toBe(0);
    });

    it('seriesIndex is reset to 0', () => {
      // test after advancing to series 2 of scored stage
      let state = createIdleState().startStage();
      state = state.expireTimer().advanceToNextStage().startNextSeries();
      for (let i = 0; i < 10; i++) {
        state = state.recordShotInSeries();
      }
      state = state.advanceToNextStage(); // SERIES_ENTERED, series index = 1
      expect(state.phase).toBe('SERIES_ENTERED');
      expect(state.currentSeriesIndex).toBe(1);

      const back = state.rewindToStage();
      expect(back.currentSeriesIndex).toBe(0);
    });

    it('timer is recreated with config of specified stage', () => {
      const state = createIdleState().startStage().expireTimer();
      expect(state.timer.isExpired).toBe(true);

      const back = state.rewindToStage(0);
      expect(back.timer.remainingSeconds).toBe(600); // BR60S unscored = 600s
      expect(back.timer.totalSeconds).toBe(600);
    });

    it('returns to stage 0 without default argument', () => {
      let state = createIdleState().startStage();
      state = state.expireTimer().advanceToNextStage();
      expect(state.currentStageIndex).toBe(1);

      const back = state.rewindToStage();
      expect(back.currentStageIndex).toBe(0);
    });
  });

  describe('immutability', () => {
    it('properties are read-only', () => {
      const state = createIdleState();
      expect(() => {
        (state as any).phase = 'ACTIVE';
      }).toThrow();
    });

    it('state transition methods do not modify the original instance', () => {
      const state = createIdleState();
      const active = state.startStage();
      expect(state.phase).toBe('IDLE');
      expect(active.phase).toBe('ACTIVE');
    });
  });

  // ============================
  // Invalid state transition error cases
  // ============================
  describe('invalid state transition error cases', () => {
    it('startStage() from SERIES_COMPLETE is an error', () => {
      expect.assertions(3);
      const state = createIdleState().startStage().expireTimer();
      expect(state.phase).toBe('SERIES_COMPLETE');
      try {
        state.startStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('startStage() from STAGE_ENTERED is an error', () => {
      expect.assertions(3);
      let state = createIdleState().startStage();
      state = state.expireTimer();
      state = state.advanceToNextStage();
      expect(state.phase).toBe('STAGE_ENTERED');
      try {
        state.startStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('recordShotInSeries() from SERIES_COMPLETE is an error', () => {
      expect.assertions(3);
      const state = createIdleState().startStage().expireTimer();
      expect(state.phase).toBe('SERIES_COMPLETE');
      try {
        state.recordShotInSeries();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('recordShotInSeries() from FINISHED is an error', () => {
      expect.assertions(2);
      const state = createIdleState().finish();
      try {
        state.recordShotInSeries();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('COMPETITION_ALREADY_FINISHED');
      }
    });

    it('expireTimer() from SERIES_COMPLETE is an error', () => {
      expect.assertions(3);
      const state = createIdleState().startStage().expireTimer();
      expect(state.phase).toBe('SERIES_COMPLETE');
      try {
        state.expireTimer();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_PHASE_TRANSITION');
      }
    });

    it('expireTimer() from FINISHED is an error', () => {
      expect.assertions(2);
      const state = createIdleState().finish();
      try {
        state.expireTimer();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('COMPETITION_ALREADY_FINISHED');
      }
    });

    it('advanceToNextStage() from IDLE is an error', () => {
      expect.assertions(2);
      const state = createIdleState();
      try {
        state.advanceToNextStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('SERIES_NOT_COMPLETE');
      }
    });

    it('advanceToNextStage() from FINISHED is an error', () => {
      expect.assertions(2);
      const state = createIdleState().finish();
      try {
        state.advanceToNextStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('COMPETITION_ALREADY_FINISHED');
      }
    });

    it('startNextSeries() from FINISHED is an error', () => {
      expect.assertions(2);
      const state = createIdleState().finish();
      try {
        state.startNextSeries();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('COMPETITION_ALREADY_FINISHED');
      }
    });

    it('startStage() from FINISHED is an error', () => {
      expect.assertions(2);
      const state = createIdleState().finish();
      try {
        state.startStage();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('COMPETITION_ALREADY_FINISHED');
      }
    });
  });
});
