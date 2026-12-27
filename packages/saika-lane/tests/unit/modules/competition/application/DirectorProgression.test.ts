// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import {
  DirectorProgression,
  type WaitForDirectorStart,
} from '@/main/modules/competition/application/DirectorProgression';
import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { RoundConfig } from '@/main/modules/competition/domain/CompetitionTypeDefinition';
import { BR60S, P25 } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

import { buildCompetitionState } from '../../../../helpers/factories';
import { createMockCommandBus, createMockTimerService, createSafetyLatch } from '../../../../helpers/mockDependencies';

const COMPETITION_ID = 'b2222222-2222-4222-a222-222222222222';
const INTERRUPTION_ID = 'e5555555-5555-4555-a555-555555555555';

function competitionAt(
  phase: CompetitionState['phase'],
  currentStageIndex: number,
  currentSeriesIndex: number,
  config: RoundConfig = BR60S.config,
): CompetitionState {
  return buildCompetitionState({
    id: COMPETITION_ID,
    sessionId: 'd4444444-4444-4444-a444-444444444444',
    config,
    phase,
    currentStageIndex,
    currentSeriesIndex,
    finishedAt: phase === 'FINISHED' ? Date.now() : null,
  });
}

function interruption(status: LaneInterruptionRecord['status']): LaneInterruptionRecord {
  return { interruptionId: INTERRUPTION_ID, status } as LaneInterruptionRecord;
}

function invalidTransition(detail: string) {
  return { code: 'INVALID_PHASE_TRANSITION', message: `Invalid phase transition: ${detail}` };
}

function safetyStopped(action: string) {
  return { message: `Safety stop stop-1 is active; ${action} is blocked` };
}

describe('DirectorProgression', () => {
  let commandBus: CommandBus;
  let timerService: ICompetitionTimer;
  let competitionState: CompetitionState;
  let competitionRepository: Pick<ICompetitionRepository, 'findById'>;
  let latch: ReturnType<typeof createSafetyLatch>;
  let assertStillJoined: Mock<() => void>;
  let waitUntil: Mock<WaitForDirectorStart>;
  let progression: DirectorProgression;

  beforeEach(() => {
    commandBus = createMockCommandBus();
    vi.mocked(commandBus.execute).mockResolvedValue(undefined);
    timerService = createMockTimerService();
    competitionState = competitionAt('IDLE', 0, 0);
    competitionRepository = { findById: vi.fn(async () => competitionState) };
    latch = createSafetyLatch();
    assertStillJoined = vi.fn();
    waitUntil = vi.fn(async () => assertStillJoined);
    progression = new DirectorProgression({
      commandBus,
      timerService,
      competitionRepository,
      safetyStopControl: latch.control,
    });
  });

  function executed(): string[] {
    return vi.mocked(commandBus.execute).mock.calls.map(([token]) => token.name);
  }

  function expectNoEffect() {
    expect(commandBus.execute).not.toHaveBeenCalled();
    expect(timerService.startAt).not.toHaveBeenCalled();
    expect(timerService.expire).not.toHaveBeenCalled();
  }

  function raiseSafetyStopDuringLookup() {
    vi.mocked(competitionRepository.findById).mockImplementation(async () => {
      latch.raise();
      return competitionState;
    });
  }

  function leaveDuringLookup() {
    vi.mocked(competitionRepository.findById).mockImplementation(async () => {
      assertStillJoined.mockImplementation(() => {
        throw ErrorCatalog.createError('MQTT_NOT_IN_COMPETITION');
      });
      return competitionState;
    });
  }

  describe('startSighting()', () => {
    const now = new Date().toISOString();

    it('does not enter sighting if safety STOP activates during the lookup', async () => {
      raiseSafetyStopDuringLookup();
      await expect(
        progression.startSighting(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 900 }, waitUntil),
      ).rejects.toMatchObject(safetyStopped('start-sighting'));
      expectNoEffect();
    });

    it('starts the sighting stage and its timer', async () => {
      await progression.startSighting(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 900 }, waitUntil);

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(executed()).toEqual(['StartStage']);
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, now, 900, assertStillJoined);
    });

    it('only restarts the timer of a Lane already in the sighting stage, for a retried command', async () => {
      competitionState = competitionAt('ACTIVE', 0, 0);

      await progression.startSighting(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 900 }, waitUntil);

      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(timerService.startAt).toHaveBeenCalledOnce();
    });

    it.each([
      ['SERIES_COMPLETE', 0, 0],
      ['ACTIVE', 1, 0],
    ] as const)('leaves a Lane in %s at %i:%i untouched', async (phase, stageIndex, seriesIndex) => {
      competitionState = competitionAt(phase, stageIndex, seriesIndex);

      await progression.startSighting(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 900 }, waitUntil);

      expectNoEffect();
    });

    it('waits for the start time, then checks the safety stop before the competition lookup', async () => {
      waitUntil.mockImplementation(async () => {
        latch.raise();
        return assertStillJoined;
      });

      await expect(
        progression.startSighting(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 900 }, waitUntil),
      ).rejects.toMatchObject(safetyStopped('start-sighting'));

      expect(waitUntil).toHaveBeenCalledWith(now);
      expect(competitionRepository.findById).not.toHaveBeenCalled();
      expectNoEffect();
    });

    it('checks again that the Lane is still joined after the competition lookup', async () => {
      leaveDuringLookup();

      await expect(
        progression.startSighting(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 900 }, waitUntil),
      ).rejects.toMatchObject({ code: 'MQTT_NOT_IN_COMPETITION' });

      expectNoEffect();
    });

    it('does not start the sighting timer when safety STOP activates during StartStage', async () => {
      vi.mocked(commandBus.execute).mockImplementation(async () => latch.raise());

      await expect(
        progression.startSighting(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 900 }, waitUntil),
      ).rejects.toMatchObject(safetyStopped('timer-started'));

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(timerService.startAt).not.toHaveBeenCalled();
    });
  });

  describe('endSighting()', () => {
    it('ends the running sighting stage', async () => {
      competitionState = competitionAt('ACTIVE', 0, 0);

      await progression.endSighting(COMPETITION_ID);

      expect(commandBus.execute).toHaveBeenCalled();
      expect(executed()).toEqual(['EndStage']);
    });

    it('rejects end-sighting before the sighting stage started', async () => {
      await expect(progression.endSighting(COMPETITION_ID)).rejects.toMatchObject(
        invalidTransition('end-sighting requires an active or completed sighting stage; current state is IDLE at 0:0'),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it.each([
      ['SERIES_COMPLETE', 0, 0],
      ['ACTIVE', 1, 0],
    ] as const)('treats a Lane in %s at %i:%i as past the sighting stage', async (phase, stageIndex, seriesIndex) => {
      competitionState = competitionAt(phase, stageIndex, seriesIndex);

      await progression.endSighting(COMPETITION_ID);

      expectNoEffect();
    });
  });

  describe('startMatch()', () => {
    const now = new Date().toISOString();

    beforeEach(() => {
      competitionState = competitionAt('SERIES_COMPLETE', 0, 0);
    });

    it('does not enter the match if safety STOP activates during the lookup', async () => {
      raiseSafetyStopDuringLookup();
      await expect(
        progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil),
      ).rejects.toMatchObject(safetyStopped('start-match'));
      expectNoEffect();
    });

    it('checks safety STOP between advancing the stage and starting a timed match', async () => {
      competitionState = CompetitionState.create(COMPETITION_ID, 'd4444444-4444-4444-a444-444444444444', P25.config)
        .startStage()
        .expireTimer();
      vi.mocked(commandBus.execute).mockImplementationOnce(async () => latch.raise());
      await expect(progression.startMatch(COMPETITION_ID, { timerStartAt: now }, waitUntil)).rejects.toMatchObject(
        safetyStopped('start-match'),
      );
      expect(executed()).toEqual(['AdvanceStage']);
      expect(timerService.startAt).not.toHaveBeenCalled();
    });

    it('enters the match and starts its timer', async () => {
      await progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil);

      expect(commandBus.execute).toHaveBeenCalledTimes(2);
      expect(executed()).toEqual(['AdvanceStage', 'StartNextSeries']);
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, now, 3600, assertStillJoined);
    });

    it('resumes only StartNextSeries when AdvanceStage already succeeded', async () => {
      competitionState = competitionAt('STAGE_ENTERED', 1, 0);

      await progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil);

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(executed()).toEqual(['StartNextSeries']);
    });

    it('resumes StartNextSeries from SERIES_ENTERED at the first match series', async () => {
      competitionState = competitionAt('SERIES_ENTERED', 1, 0);

      await progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil);

      expect(executed()).toEqual(['StartNextSeries']);
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, now, 3600, assertStillJoined);
    });

    it('restarts only the match timer of a Lane already firing the first match series', async () => {
      competitionState = competitionAt('ACTIVE', 1, 0);

      await progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil);

      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, now, 3600, assertStillJoined);
    });

    it.each([
      ['ACTIVE', 1, 1],
      ['SERIES_COMPLETE', 1, 0],
    ] as const)('leaves a Lane in %s at %i:%i untouched', async (phase, stageIndex, seriesIndex) => {
      competitionState = competitionAt(phase, stageIndex, seriesIndex);

      await progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil);

      expectNoEffect();
    });

    it('rejects a conventional MATCH start without its generic timer duration', async () => {
      await expect(progression.startMatch(COMPETITION_ID, { timerStartAt: now }, waitUntil)).rejects.toThrow(
        new Error('A conventional match requires timerDurationSeconds'),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it('enters a timed-target MATCH without starting the generic timer', async () => {
      competitionState = CompetitionState.create(COMPETITION_ID, 'd4444444-4444-4444-a444-444444444444', P25.config)
        .startStage()
        .expireTimer();

      await progression.startMatch(COMPETITION_ID, { timerStartAt: now }, waitUntil);

      expect(executed()).toEqual(['AdvanceStage', 'StartNextSeries']);
      expect(timerService.startAt).not.toHaveBeenCalled();
    });

    it('rejects a generic MATCH timer for a timed-target match', async () => {
      competitionState = CompetitionState.create(COMPETITION_ID, 'd4444444-4444-4444-a444-444444444444', P25.config)
        .startStage()
        .expireTimer();

      await expect(
        progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 600 }, waitUntil),
      ).rejects.toThrow(new Error('A timed-target match must not use a generic MATCH timer'));

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it('rejects a match start before the sighting stage completed', async () => {
      competitionState = competitionAt('ACTIVE', 0, 0);

      await expect(
        progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil),
      ).rejects.toMatchObject(
        invalidTransition('start-match requires a completed sighting stage; current state is ACTIVE at 0:0'),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it('rejects a match start in a round without a scored stage', async () => {
      competitionState = competitionAt('SERIES_COMPLETE', 0, 0, {
        ...BR60S.config,
        stages: BR60S.config.stages.map((stage) => ({ ...stage, scored: false })),
      });

      await expect(
        progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil),
      ).rejects.toMatchObject(
        invalidTransition('start-match requires a configured scored stage; current state is SERIES_COMPLETE at 0:0'),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it('waits for the start time, then checks the safety stop before the competition lookup', async () => {
      waitUntil.mockImplementation(async () => {
        latch.raise();
        return assertStillJoined;
      });

      await expect(
        progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil),
      ).rejects.toMatchObject(safetyStopped('start-match'));

      expect(waitUntil).toHaveBeenCalledWith(now);
      expect(competitionRepository.findById).not.toHaveBeenCalled();
    });

    it('checks again that the Lane is still joined after the competition lookup', async () => {
      leaveDuringLookup();

      await expect(
        progression.startMatch(COMPETITION_ID, { timerStartAt: now, timerDurationSeconds: 3600 }, waitUntil),
      ).rejects.toMatchObject({ code: 'MQTT_NOT_IN_COMPETITION' });

      expectNoEffect();
    });
  });

  describe('advanceSeries()', () => {
    beforeEach(() => {
      competitionState = competitionAt('SERIES_COMPLETE', 1, 0);
    });

    it('advances and starts the next series', async () => {
      await progression.advanceSeries(COMPETITION_ID, { stageIndex: 1, fromSeriesIndex: 0 }, waitUntil);

      expect(commandBus.execute).toHaveBeenCalledTimes(2);
      expect(executed()).toEqual(['AdvanceStage', 'StartNextSeries']);
      expect(waitUntil).not.toHaveBeenCalled();
    });

    it('does not advance again when a retried Lane is already at the destination series', async () => {
      competitionState = competitionAt('ACTIVE', 1, 1);

      await expect(
        progression.advanceSeries(COMPETITION_ID, { stageIndex: 1, fromSeriesIndex: 0 }, waitUntil),
      ).resolves.toBeUndefined();

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it('resumes only StartNextSeries when the first half of an advance already succeeded', async () => {
      competitionState = competitionAt('SERIES_ENTERED', 1, 1);

      await progression.advanceSeries(COMPETITION_ID, { stageIndex: 1, fromSeriesIndex: 0 }, waitUntil);

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(executed()).toEqual(['StartNextSeries']);
    });

    it('resumes StartNextSeries when every Lane reports the persisted destination', async () => {
      competitionState = competitionAt('SERIES_ENTERED', 1, 5);

      await progression.advanceSeries(
        COMPETITION_ID,
        { stageIndex: 1, fromSeriesIndex: 5, resumeOnly: true },
        waitUntil,
      );

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(executed()).toEqual(['StartNextSeries']);
    });

    it('does not advance a Lane that already started a resume-only destination', async () => {
      competitionState = competitionAt('ACTIVE', 1, 2);

      await progression.advanceSeries(
        COMPETITION_ID,
        { stageIndex: 1, fromSeriesIndex: 2, resumeOnly: true },
        waitUntil,
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it('acknowledges an advance of a finished competition without effect', async () => {
      competitionState = competitionAt('FINISHED', 1, 5);

      await progression.advanceSeries(COMPETITION_ID, { stageIndex: 1, fromSeriesIndex: 5 }, waitUntil);

      expectNoEffect();
    });

    it.each([
      { from: 9, phase: 'SERIES_COMPLETE', at: 0, expected: 'existing series 1:9' },
      { from: 2, phase: 'SERIES_COMPLETE', at: 0, expected: 'series 1:2' },
      { from: 0, phase: 'ACTIVE', at: 0, expected: 'completed series 1:0' },
      { from: 5, phase: 'SERIES_COMPLETE', at: 5, expected: 'a series after 1:5' },
    ] as const)('rejects an advance from 1:$from while the Lane is $phase at 1:$at', async (row) => {
      competitionState = competitionAt(row.phase, 1, row.at);

      await expect(
        progression.advanceSeries(COMPETITION_ID, { stageIndex: 1, fromSeriesIndex: row.from }, waitUntil),
      ).rejects.toMatchObject(
        invalidTransition(`advance-series requires ${row.expected}; current state is ${row.phase} at 1:${row.at}`),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it.each([
      { phase: 'SERIES_COMPLETE', at: 0, from: 0 },
      { phase: 'ACTIVE', at: 2, from: 1 },
    ] as const)('ignores a resume-only advance from 1:$from while the Lane is $phase at 1:$at', async (row) => {
      competitionState = competitionAt(row.phase, 1, row.at);

      await progression.advanceSeries(
        COMPETITION_ID,
        { stageIndex: 1, fromSeriesIndex: row.from, resumeOnly: true },
        waitUntil,
      );

      expectNoEffect();
    });

    it('leaves a Lane beyond the destination untouched', async () => {
      competitionState = competitionAt('SERIES_ENTERED', 1, 2);

      await progression.advanceSeries(COMPETITION_ID, { stageIndex: 1, fromSeriesIndex: 0 }, waitUntil);

      expectNoEffect();
    });

    it('starts the next series and its timer at the Director start time', async () => {
      const timerStartAt = new Date().toISOString();

      await progression.advanceSeries(
        COMPETITION_ID,
        { stageIndex: 1, fromSeriesIndex: 0, timerStartAt, timerDurationSeconds: 300 },
        waitUntil,
      );

      expect(executed()).toEqual(['AdvanceStage', 'StartNextSeries']);
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, timerStartAt, 300, assertStillJoined);
      const [, startNextSeriesAt] = vi.mocked(commandBus.execute).mock.invocationCallOrder;
      expect(vi.mocked(waitUntil).mock.invocationCallOrder[0]).toBeLessThan(startNextSeriesAt!);
      expect(vi.mocked(timerService.startAt).mock.invocationCallOrder[0]).toBeGreaterThan(startNextSeriesAt!);
    });

    it('does not start the next series when safety STOP activates during the wait', async () => {
      competitionState = competitionAt('SERIES_ENTERED', 1, 1);
      waitUntil.mockImplementation(async () => {
        latch.raise();
        return assertStillJoined;
      });

      await expect(
        progression.advanceSeries(
          COMPETITION_ID,
          { stageIndex: 1, fromSeriesIndex: 0, timerStartAt: new Date().toISOString(), timerDurationSeconds: 600 },
          waitUntil,
        ),
      ).rejects.toMatchObject(safetyStopped('advance-series'));

      expectNoEffect();
    });

    it('does not start the next series when safety STOP activates during AdvanceStage', async () => {
      vi.mocked(commandBus.execute).mockImplementation(async () => latch.raise());

      await expect(
        progression.advanceSeries(COMPETITION_ID, { stageIndex: 1, fromSeriesIndex: 0 }, waitUntil),
      ).rejects.toMatchObject(safetyStopped('advance-series'));

      expect(executed()).toEqual(['AdvanceStage']);
    });
  });

  describe('finish()', () => {
    it('finishes the competition', async () => {
      await progression.finish(COMPETITION_ID);

      expect(executed()).toEqual(['FinishCompetition']);
    });

    it('accepts a retry of an already finished competition', async () => {
      vi.mocked(commandBus.execute).mockRejectedValueOnce(
        Object.assign(new Error('already finished'), { code: 'COMPETITION_ALREADY_FINISHED' }),
      );

      await expect(progression.finish(COMPETITION_ID)).resolves.toBeUndefined();
    });

    it('reports any other failure', async () => {
      vi.mocked(commandBus.execute).mockRejectedValueOnce(new Error('finish failed'));

      await expect(progression.finish(COMPETITION_ID)).rejects.toThrow('finish failed');
    });
  });

  describe('timerStarted()', () => {
    const timer = { timerStartAt: new Date().toISOString(), timerDurationSeconds: 600 };

    beforeEach(() => {
      competitionState = competitionAt('ACTIVE', 0, 0);
    });

    it('starts the timer Director started', async () => {
      await progression.timerStarted(COMPETITION_ID, timer);

      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, timer.timerStartAt, 600, undefined);
    });

    it('ignores a timer start of a finished competition', async () => {
      competitionState = competitionAt('FINISHED', 1, 5);

      await progression.timerStarted(COMPETITION_ID, timer);

      expectNoEffect();
    });

    it('does not start the timer when safety STOP activates during the competition lookup', async () => {
      raiseSafetyStopDuringLookup();

      await expect(progression.timerStarted(COMPETITION_ID, timer)).rejects.toMatchObject(
        safetyStopped('timer-started'),
      );

      expect(timerService.startAt).not.toHaveBeenCalled();
    });
  });

  describe('timerExpired()', () => {
    it('expires the local competition timer', async () => {
      competitionState = competitionAt('ACTIVE', 0, 0);

      await progression.timerExpired(COMPETITION_ID);

      expect(timerService.expire).toHaveBeenCalledWith(COMPETITION_ID);
    });

    it('ignores a timer expiry of a finished competition', async () => {
      competitionState = competitionAt('FINISHED', 1, 5);

      await progression.timerExpired(COMPETITION_ID);

      expectNoEffect();
    });
  });

  describe('continuesInterruptedStage() with advanceSeries()', () => {
    it.each(['SIGHTING', 'RUNNING_MATCH'] as const)(
      'accepts same-stage advance-series after %s resume',
      async (status) => {
        competitionState = competitionAt('SERIES_COMPLETE', 1, 0);
        const command = { stageIndex: 1, fromSeriesIndex: 0 };

        await expect(
          progression.continuesInterruptedStage(COMPETITION_ID, command, interruption(status)),
        ).resolves.toBe(true);
        await progression.advanceSeries(COMPETITION_ID, command, waitUntil);

        expect(commandBus.execute).toHaveBeenCalled();
      },
    );

    it('retries the missing start of the final entered series after an official resume', async () => {
      competitionState = competitionAt('SERIES_ENTERED', 1, 5);
      const command = { stageIndex: 1, fromSeriesIndex: 4 };

      await expect(
        progression.continuesInterruptedStage(COMPETITION_ID, command, interruption('RUNNING_MATCH')),
      ).resolves.toBe(true);
      await progression.advanceSeries(COMPETITION_ID, command, waitUntil);

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(executed()).toEqual(['StartNextSeries']);
    });

    it('accepts resumeOnly at an already-entered same-stage destination', async () => {
      competitionState = competitionAt('SERIES_ENTERED', 1, 1);
      const command = { stageIndex: 1, fromSeriesIndex: 1, resumeOnly: true };

      await expect(
        progression.continuesInterruptedStage(COMPETITION_ID, command, interruption('RUNNING_MATCH')),
      ).resolves.toBe(true);
      await progression.advanceSeries(COMPETITION_ID, command, waitUntil);

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(executed()).toEqual(['StartNextSeries']);
    });

    it.each([
      {
        reason: 'while the stage clock is still paused',
        status: 'PAUSED',
        at: 0,
        command: { stageIndex: 1, fromSeriesIndex: 0 },
      },
      {
        reason: 'that brings its own timer',
        status: 'RUNNING_MATCH',
        at: 0,
        command: {
          stageIndex: 1,
          fromSeriesIndex: 0,
          timerStartAt: '2026-02-24T10:00:00.000Z',
          timerDurationSeconds: 300,
        },
      },
      {
        reason: 'of another stage',
        status: 'RUNNING_MATCH',
        at: 0,
        command: { stageIndex: 0, fromSeriesIndex: 0 },
      },
      {
        reason: 'past the last completed series',
        status: 'RUNNING_MATCH',
        at: 5,
        command: { stageIndex: 1, fromSeriesIndex: 5 },
      },
    ] as const)('keeps blocking an advance-series $reason', async ({ status, at, command }) => {
      competitionState = competitionAt('SERIES_COMPLETE', 1, at);

      await expect(progression.continuesInterruptedStage(COMPETITION_ID, command, interruption(status))).resolves.toBe(
        false,
      );
    });
  });
});
