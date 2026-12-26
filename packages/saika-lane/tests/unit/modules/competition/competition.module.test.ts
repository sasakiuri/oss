// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  initializeLogger: vi.fn(),
  resetLogger: vi.fn(),
}));

import {
  AdvanceStageToken,
  EndStageToken,
  FinishCompetitionToken,
  GetCompetitionStateToken,
  SetAthleteTargetModeToken,
  GetCompetitionTypesToken,
  StartCompetitionToken,
  StartNextSeriesToken,
  StartStageToken,
} from '@/main/modules/competition';
import { competitionEventForwarding } from '@/main/modules/competition/application/competitionEventForwarding';
import { competitionModule } from '@/main/modules/competition/competition.module';
import { CompetitionTypeRegistry } from '@/main/modules/competition/domain/CompetitionTypeRegistry';
import { ALL_COMPETITION_TYPES } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import { DirectorMembership } from '@/main/modules/lane-assignment';
import type { LaneHandlers } from '@/main/shared-infra/ipc/IpcRouter';
import { competitionContract } from '@/shared/ipc/contracts';

import { buildCompetitionState } from '../../../helpers/factories';
import {
  createMockStartup,
  createSafetyLatch,
  createMockStorage,
  createMockCommandBus,
  createMockCompetitionRepository,
  createMockEventBus,
  createMockIpcRouter,
  registeredHandlers,
  createMockQueryBus,
  createMockSessionRepository,
  createMockTimerService,
} from '../../../helpers/mockDependencies';

describe('competition.module', () => {
  let commandBus: ReturnType<typeof createMockCommandBus>;
  let queryBus: ReturnType<typeof createMockQueryBus>;
  let eventBus: ReturnType<typeof createMockEventBus>;
  let ipcRouter: ReturnType<typeof createMockIpcRouter>;
  let sessionRepository: ReturnType<typeof createMockSessionRepository>;
  let competitionRepository: ReturnType<typeof createMockCompetitionRepository>;
  let timerService: ReturnType<typeof createMockTimerService>;

  beforeEach(() => {
    commandBus = createMockCommandBus();
    queryBus = createMockQueryBus();
    eventBus = createMockEventBus();
    ipcRouter = createMockIpcRouter();
    sessionRepository = createMockSessionRepository();
    competitionRepository = createMockCompetitionRepository();
    timerService = createMockTimerService();
  });

  function registerModule(
    startup = createMockStartup(),
    membership = new DirectorMembership(createMockStorage(), eventBus),
    safety = createSafetyLatch(),
    stopped?: 'PAUSED' | 'RESUME_PENDING',
  ) {
    return competitionModule.register({
      startup,
      membership,
      safetyStopControl: safety.control as import('@/main/modules/safety-stop').ILaneSafetyStopControl,
      commandBus,
      queryBus,
      eventBus,
      sessionRepository,
      competitionRepository,
      ipcRouter,
      timerService,
      competitionInterruptionControl: {
        get: () => (stopped ? { status: stopped } : null),
      } as unknown as ICompetitionInterruptionControl,
      competitionTypes: new CompetitionTypeRegistry(ALL_COMPETITION_TYPES),
    });
  }

  describe('metadata', () => {
    it('should have name "competition"', () => {
      expect(competitionModule.name).toBe('competition');
    });

    it('should declare correct dependencies', () => {
      expect(competitionModule.deps).toEqual([
        'membership',
        'safetyStopControl',
        'startup',
        'commandBus',
        'queryBus',
        'eventBus',
        'sessionRepository',
        'competitionRepository',
        'ipcRouter',
        'timerService',
        'competitionInterruptionControl',
        'competitionTypes',
      ]);
    });
  });

  describe('register', () => {
    it.each([false, true])(
      'projects the live timer status rather than inferring it from SERIES_COMPLETE (running=%s)',
      async (running) => {
        registerModule();
        vi.mocked(queryBus.execute).mockResolvedValue({
          id: 'run',
          phase: 'SERIES_COMPLETE',
          timer: { remainingSeconds: 4500, totalSeconds: 4500 },
        });
        vi.mocked(timerService.sample).mockReturnValue(
          running
            ? {
                running: true,
                remainingMs: 600000,
                sampledAt: Date.now(),
                generation: 1,
              }
            : null,
        );
        const handlers = registeredHandlers(ipcRouter, competitionContract);
        expect((await handlers.getCompetitionState({ competitionId: 'run' })).timer.running).toBe(running);
      },
    );
    it('forwards its competition events to the renderer and follows the competition state until disposed', () => {
      const registration = registerModule();
      expect(registration).toEqual({ eventForwarding: competitionEventForwarding, dispose: expect.any(Function) });
      expect(eventBus.on).toHaveBeenCalledWith('ShotRecorded', expect.any(Function));
      (registration as { dispose(): void }).dispose();
      eventBus.emit({ type: 'PhaseChanged', timestamp: 0, aggregateId: 'run' } as never);
      expect(competitionRepository.findActive).not.toHaveBeenCalled();
    });

    it('should register 7 command handlers', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledTimes(7);
    });

    it('should register StartCompetition command handler', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledWith(StartCompetitionToken, expect.any(Function));
    });

    it('should register StartStage command handler', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledWith(StartStageToken, expect.any(Function));
    });

    it('should register StartNextSeries command handler', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledWith(StartNextSeriesToken, expect.any(Function));
    });

    it('should register AdvanceStage command handler', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledWith(AdvanceStageToken, expect.any(Function));
    });

    it('should register EndStage command handler', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledWith(EndStageToken, expect.any(Function));
    });

    it('should register FinishCompetition command handler', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledWith(FinishCompetitionToken, expect.any(Function));
    });

    it('permits the explicit existing creator for an unknown saved type only while no run is active', async () => {
      const startup = createMockStartup();
      vi.mocked(startup.snapshot).mockResolvedValue({
        status: 'ERROR',
        error: 'Unknown type',
        competitionId: null,
        sessionId: null,
        canFinish: false,
        currentSeriesStartIndex: 0,
        canChooseType: true,
      });
      registerModule(startup);
      vi.mocked(commandBus.execute).mockResolvedValue({ competitionId: 'new', sessionId: 'session' });
      const handlers = registeredHandlers(ipcRouter, competitionContract);
      await handlers.startCompetition({ competitionTypeId: 'AR60' });
      expect(commandBus.execute).toHaveBeenCalledWith(StartCompetitionToken, { competitionTypeId: 'AR60' });
    });

    describe('local progress permissions', () => {
      type ProgressHandlers = LaneHandlers<typeof competitionContract>;
      const progress: Array<[keyof ProgressHandlers, (handlers: ProgressHandlers) => Promise<unknown>]> = [
        ['startCompetition', (h) => h.startCompetition({ competitionTypeId: 'AR60' })],
        ['startStage', (h) => h.startStage({ competitionId: 'comp-1' })],
        ['startNextSeries', (h) => h.startNextSeries({ competitionId: 'comp-1' })],
        ['advanceStage', (h) => h.advanceStage({ competitionId: 'comp-1' })],
        ['endStage', (h) => h.endStage({ competitionId: 'comp-1' })],
      ];

      function registerJoined(competitionId: string | null, safety = createSafetyLatch()): ProgressHandlers {
        const membership = new DirectorMembership(createMockStorage(), eventBus);
        membership.setCompetitionId(competitionId);
        registerModule(createMockStartup(), membership, safety);
        vi.mocked(commandBus.execute).mockResolvedValue({ competitionId: 'comp-1', sessionId: 'session-1' });
        return registeredHandlers(ipcRouter, competitionContract);
      }

      it.each(progress.filter(([name]) => name.startsWith('start')))(
        'blocks local %s while a safety stop is active',
        async (_name, run) => {
          const safety = createSafetyLatch();
          const handlers = registerJoined(null, safety);
          safety.raise();
          await expect(run(handlers)).rejects.toThrow('Safety stop stop-1 is active');
          expect(commandBus.execute).not.toHaveBeenCalled();
        },
      );
      it('keeps the Director refusal first when a joined Lane has a safety stop', async () => {
        const safety = createSafetyLatch();
        const handlers = registerJoined('director-competition', safety);
        safety.raise();
        await expect(handlers.startStage({ competitionId: 'director-competition' })).rejects.toThrow(
          'Competition progress is controlled by Director',
        );
        expect(commandBus.execute).not.toHaveBeenCalled();
      });
      it.each(progress)('rejects %s with the reason the Lane screen shows', async (_name, run) => {
        const handlers = registerJoined('director-competition');

        await expect(run(handlers)).rejects.toThrow('Competition progress is controlled by Director');
        expect(commandBus.execute).not.toHaveBeenCalled();
      });

      it.each(['PAUSED', 'RESUME_PENDING'] as const)(
        'refuses local progress for a standalone run in %s',
        async (status) => {
          vi.mocked(competitionRepository.findActive).mockResolvedValue(buildCompetitionState().startStage());
          registerModule(
            createMockStartup(),
            new DirectorMembership(createMockStorage(), eventBus),
            createSafetyLatch(),
            status,
          );
          const handlers = registeredHandlers(ipcRouter, competitionContract);
          for (const [, run] of progress) {
            await expect(run(handlers)).rejects.toThrow('Restore or finish the saved run before starting again');
          }
          expect(commandBus.execute).not.toHaveBeenCalled();
        },
      );

      it.each(progress)('runs %s when the Lane is not joined', async (_name, run) => {
        const handlers = registerJoined(null);

        await run(handlers);

        expect(commandBus.execute).toHaveBeenCalledOnce();
      });
    });

    it('routes the athlete IPC command through its dedicated CQRS handler', async () => {
      registerModule();
      expect(commandBus.register).toHaveBeenCalledWith(SetAthleteTargetModeToken, expect.any(Function));
      const handlers = registeredHandlers(ipcRouter, competitionContract);
      const input = { competitionId: 'comp-1', stageIndex: 1, seriesIndex: 2, mode: 'MATCH' as const };
      await handlers.setAthleteTargetMode(input);
      expect(commandBus.execute).toHaveBeenCalledWith(SetAthleteTargetModeToken, input);
    });

    it('should register 2 query handlers', () => {
      registerModule();

      expect(queryBus.register).toHaveBeenCalledTimes(2);
    });

    it('should register GetCompetitionState query handler', () => {
      registerModule();

      expect(queryBus.register).toHaveBeenCalledWith(GetCompetitionStateToken, expect.any(Function));
    });

    it('should register GetCompetitionTypes query handler', () => {
      registerModule();

      expect(queryBus.register).toHaveBeenCalledWith(GetCompetitionTypesToken, expect.any(Function));
    });

    it('should register IPC handlers with competitionContract', () => {
      registerModule();

      expect(ipcRouter.register).toHaveBeenCalledTimes(1);
      expect(ipcRouter.register).toHaveBeenCalledWith(competitionContract, expect.any(Object));
    });

    it('does not record shot progress from the unawaited ShotRecorded event', async () => {
      registerModule();

      eventBus.emit({ type: 'ShotRecorded', timestamp: 0, aggregateId: 'session-1' } as never);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(competitionRepository.save).not.toHaveBeenCalled();
      expect(competitionRepository.findActive).toHaveBeenCalledTimes(1);
    });

    it('should subscribe to PhaseChanged event', () => {
      registerModule();

      expect(eventBus.on).toHaveBeenCalledWith('PhaseChanged', expect.any(Function));
    });
  });
});
