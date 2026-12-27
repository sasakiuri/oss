// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('@/main/shared-infra/errors/ErrorCatalog', () => ({
  ErrorCatalog: {
    createError: (code: string, metadata?: Record<string, unknown>) => {
      const err = new Error(metadata?.detail ? `${code}: ${metadata.detail}` : code);
      (err as unknown as { code: string }).code = code;
      return err;
    },
  },
}));

import { DirectorProgression } from '@/main/modules/competition/application/DirectorProgression';
import { DirectorShootOff } from '@/main/modules/competition/application/DirectorShootOff';
import { DirectorTimedTarget } from '@/main/modules/competition/application/DirectorTimedTarget';
import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { BR60S } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import { Timer } from '@/main/modules/competition/domain/Timer';
import { LaneTimerService } from '@/main/modules/competition/infra/LaneTimerService';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import type { ICompetitionShootOffControl } from '@/main/modules/competition-shoot-off';
import {
  BroadcastCommandHandler,
  type BroadcastCommandHandlerDeps,
} from '@/main/modules/mqtt/application/commands/BroadcastCommandHandler';
import { CommandIdempotencyGuard } from '@/main/modules/mqtt/application/commands/CommandIdempotencyGuard';
import { LaneCommandProcessor } from '@/main/modules/mqtt/application/commands/LaneCommandProcessor';
import type { LaneCompetitionStatePublisher } from '@/main/modules/mqtt/application/LaneCompetitionStatePublisher';
import type { LaneScorePublisher } from '@/main/modules/mqtt/application/LaneScorePublisher';
import { CommandAuthorizationPolicy } from '@/main/modules/mqtt/domain/CommandAuthorizationPolicy';
import type { ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { ITimedTargetControl } from '@/main/modules/timed-target';

import { buildCompetitionState } from '../../../../../helpers/factories';
import { flushPromises } from '../../../../../helpers/flushPromises';
import {
  createMockCommandBus,
  createMockCompetitionRepository,
  createMockEventBus,
  createMockMqttClient,
  createMockStorage,
  createMockTimerService,
  createSafetyLatch,
} from '../../../../../helpers/mockDependencies';

// Valid UUIDs (version 4 format)
const LANE_ID = 'a1111111-1111-4111-a111-111111111111';
const COMPETITION_ID = 'b2222222-2222-4222-a222-222222222222';
const COMMAND_ID = 'c3333333-3333-4333-a333-333333333333';
const OTHER_LANE_ID = 'e5555555-5555-4555-a555-555555555555';
const RUN_ID = 'f6666666-6666-4666-a666-666666666666';

function buildCommand(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    commandId: COMMAND_ID,
    issuedBy: 'director',
    issuedAt: new Date().toISOString(),
    ...overrides,
  };
}

function createCompetitionState(
  phase: CompetitionState['phase'],
  currentStageIndex: number,
  currentSeriesIndex: number,
): CompetitionState {
  return buildCompetitionState({
    id: COMPETITION_ID,
    sessionId: 'd4444444-4444-4444-a444-444444444444',
    phase,
    currentStageIndex,
    currentSeriesIndex,
    finishedAt: phase === 'FINISHED' ? Date.now() : null,
  });
}

describe('BroadcastCommandHandler', () => {
  let mqttClient: ReturnType<typeof createMockMqttClient>;
  let commandBus: ReturnType<typeof createMockCommandBus>;
  let timerService: ICompetitionTimer;
  let competitionRepository: Pick<ICompetitionRepository, 'findById'>;
  let competitionStatePublisher: LaneCompetitionStatePublisher;
  let scorePublisher: LaneScorePublisher;
  let competitionState: CompetitionState;
  let guard: CommandIdempotencyGuard;
  let interruptionControl: ICompetitionInterruptionControl;
  let shootOffControl: ICompetitionShootOffControl;
  let startupReady: boolean;
  let handler: BroadcastCommandHandler;

  /**
   * The Lane collaborators of the competition services, which the handler gets built from the mocks of each test
   * unless the test replaces a service.
   */
  interface HandlerOverrides extends Partial<
    Pick<BroadcastCommandHandlerDeps, 'progression' | 'shootOff' | 'timedTarget'>
  > {
    safetyStopControl?: Pick<ILaneSafetyStopControl, 'isStopped' | 'getState'>;
    timedTargetControl?: ITimedTargetControl;
  }

  function createHandler(overrides: HandlerOverrides = {}): BroadcastCommandHandler {
    const safetyStopControl = overrides.safetyStopControl ?? { isStopped: () => false, getState: () => null };
    const timedTargetControl =
      overrides.timedTargetControl ??
      ({
        getState: vi.fn().mockReturnValue(null),
        cancel: vi.fn(),
      } as unknown as ITimedTargetControl);
    const laneIdentity = { laneId: () => LANE_ID };
    return new BroadcastCommandHandler({
      mqttClient,
      processor: new LaneCommandProcessor({
        mqttClient,
        idempotencyGuard: guard,
        commandAuthorization: new CommandAuthorizationPolicy(),
        laneIdentity: { laneId: () => LANE_ID },
        isReady: () => startupReady,
        latches: {
          safetyStop: safetyStopControl,
          interruptions: interruptionControl,
          reserveTransfer: { assertMutationAllowed: vi.fn() },
        },
      }),
      progression:
        overrides.progression ??
        new DirectorProgression({ commandBus, timerService, competitionRepository, safetyStopControl }),
      shootOff:
        overrides.shootOff ??
        new DirectorShootOff({
          competitionRepository,
          shootOffControl,
          timedTargetControl,
          safetyStopControl,
          laneIdentity,
        }),
      timedTarget:
        overrides.timedTarget ??
        new DirectorTimedTarget({ competitionRepository, timedTargetControl, safetyStopControl }),
      competitionStatePublisher,
      scorePublisher,
      laneIdentity,
    });
  }

  beforeEach(() => {
    startupReady = true;
    mqttClient = createMockMqttClient();
    commandBus = createMockCommandBus();
    timerService = createMockTimerService();
    competitionState = createCompetitionState('ACTIVE', 0, 0);
    competitionRepository = {
      findById: vi.fn(async () => competitionState),
    };
    competitionStatePublisher = {
      publishCurrentState: vi.fn().mockResolvedValue(undefined),
    } as unknown as LaneCompetitionStatePublisher;
    scorePublisher = {
      publishCurrentScore: vi.fn().mockResolvedValue(undefined),
    } as unknown as LaneScorePublisher;
    guard = new CommandIdempotencyGuard();
    interruptionControl = {
      pause: vi.fn(),
      resume: vi.fn(),
      resumeMatch: vi.fn(),
      get: vi.fn().mockReturnValue(null),
      clear: vi.fn(),
    };
    shootOffControl = {
      open: vi.fn((input) => ({ ...input, status: 'OPEN' as const, recordedShotIds: [] })),
      close: vi.fn(),
      getState: vi.fn().mockReturnValue(null),
      canAcceptShot: vi.fn().mockReturnValue(false),
      recordShot: vi.fn(),
    };
    handler = createHandler();

    (commandBus.execute as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function sendMessage(action: string, payload: Record<string, unknown>): Promise<void> {
    await handler.subscribeToCompetition(COMPETITION_ID);
    const topic = `saika/competition/${COMPETITION_ID}/command/${action}`;
    mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(payload)));
    await flushPromises();
  }

  function lastAcknowledgement(): { status: string; error?: { code: string; message: string } } {
    const acknowledgements = vi
      .mocked(mqttClient.publish)
      .mock.calls.filter(([topic]) => topic.includes('/acknowledgement/'));
    return JSON.parse(acknowledgements.at(-1)![1] as string);
  }

  function expectExecutionFailure(message: string) {
    expect(lastAcknowledgement()).toMatchObject({
      status: 'error',
      error: { code: 'MQTT_COMMAND_EXECUTION_FAILED', message },
    });
  }

  it('subscribes to competition broadcast topic', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);

    expect(mqttClient.subscribe).toHaveBeenCalledWith(`saika/competition/${COMPETITION_ID}/command/+`, 1);
  });

  it('unsubscribes from competition broadcast topic', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);
    await handler.unsubscribeFromCompetition();

    expect(mqttClient.unsubscribe).toHaveBeenCalledWith(`saika/competition/${COMPETITION_ID}/command/+`);
  });

  it('does not open a subscription superseded by a leave while closing the previous topic', async () => {
    const opening = handler.subscribeToCompetition(COMPETITION_ID);
    await handler.unsubscribeFromCompetition();
    await opening;
    expect(mqttClient.subscribe).not.toHaveBeenCalled();
    expect(mqttClient.onMessage).not.toHaveBeenCalled();
  });

  it('keeps only the latest join when a previous unsubscribe completes late', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(mqttClient.unsubscribe).mockReturnValueOnce(delayed);
    const earlier = handler.subscribeToCompetition(COMPETITION_ID);
    const latest = 'd4444444-4444-4444-a444-444444444444';
    await handler.subscribeToCompetition(latest);
    release();
    await earlier;
    expect(mqttClient.subscribe).toHaveBeenCalledTimes(2);
    await handler.unsubscribeFromCompetition();
    expect(mqttClient.unsubscribe).toHaveBeenLastCalledWith(`saika/competition/${latest}/command/+`);
  });

  it('subscribes before it registers the command listener', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);
    const [subscribedAt] = vi.mocked(mqttClient.subscribe).mock.invocationCallOrder;
    const [listenedAt] = vi.mocked(mqttClient.onMessage).mock.invocationCallOrder;
    expect(subscribedAt).toBeLessThan(listenedAt!);
  });

  it.each([
    'start-sighting',
    'end-sighting',
    'start-match',
    'advance-series',
    'finish-competition',
    'timer-started',
    'timer-expired',
  ])('rejects %s with an error ACK before any mutation while startup is ERROR', async (action) => {
    startupReady = false;
    const now = new Date().toISOString();
    await sendMessage(
      action,
      buildCommand({
        timerStartAt: now,
        timerDurationSeconds: 100,
        timerScope: 'STAGE',
        stageIndex: 1,
        seriesIndex: null,
        fromSeriesIndex: 0,
        expiredAt: now,
      }),
    );
    expect(commandBus.execute).not.toHaveBeenCalled();
    expect(competitionRepository.findById).not.toHaveBeenCalled();
    expect(timerService.startAt).not.toHaveBeenCalled();
    expect(timerService.expire).not.toHaveBeenCalled();
    expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
    expect(scorePublisher.publishCurrentScore).not.toHaveBeenCalled();
    const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
    expect(ack).toMatchObject({ status: 'error', error: { message: expect.stringContaining('not READY') } });
    expect(vi.mocked(mqttClient.publish).mock.calls).toHaveLength(1);
  });

  describe('targeted commands', () => {
    beforeEach(() => {
      competitionState = createCompetitionState('IDLE', 0, 0);
    });

    it('skips when targetLaneIds does not include our laneId', async () => {
      const cmd = buildCommand({
        timerStartAt: new Date().toISOString(),
        timerDurationSeconds: 900,
        targetLaneIds: ['d4444444-4444-4444-a444-444444444444'],
      });

      await sendMessage('start-sighting', cmd);

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it('proceeds when targetLaneIds includes our laneId', async () => {
      const cmd = buildCommand({
        timerStartAt: new Date().toISOString(),
        timerDurationSeconds: 900,
        targetLaneIds: [LANE_ID],
      });

      await sendMessage('start-sighting', cmd);

      expect(commandBus.execute).toHaveBeenCalled();
    });

    it('ignores a targeted command for another pair of Lanes', async () => {
      await sendMessage(
        'start-shoot-off',
        buildCommand({
          runId: RUN_ID,
          iteration: 1,
          timerStartAt: new Date().toISOString(),
          timerDurationSeconds: 50,
          shotsPerLane: 1,
          targetLaneIds: [OTHER_LANE_ID, 'a7777777-7777-4777-a777-777777777777'],
        }),
      );

      expect(shootOffControl.open).not.toHaveBeenCalled();
      expect(mqttClient.publish).not.toHaveBeenCalled();
    });
  });

  describe('competition services', () => {
    const now = new Date().toISOString();
    const SEQUENCE_ID = '07777777-7777-4777-a777-777777777777';
    let progression: { [Method in keyof DirectorProgression]: Mock };
    let shootOff: { [Method in keyof DirectorShootOff]: Mock };
    let timedTarget: { [Method in keyof DirectorTimedTarget]: Mock };

    beforeEach(() => {
      progression = {
        startSighting: vi.fn(),
        endSighting: vi.fn(),
        startMatch: vi.fn(),
        advanceSeries: vi.fn(),
        finish: vi.fn(),
        timerStarted: vi.fn(),
        timerExpired: vi.fn(),
        continuesInterruptedStage: vi.fn().mockResolvedValue(false),
      };
      shootOff = { start: vi.fn(), stop: vi.fn() };
      timedTarget = { start: vi.fn(), recordUnload: vi.fn(), cancel: vi.fn() };
      handler = createHandler({
        progression: progression as unknown as DirectorProgression,
        shootOff: shootOff as unknown as DirectorShootOff,
        timedTarget: timedTarget as unknown as DirectorTimedTarget,
      });
    });

    const calls: {
      action: string;
      fields: Record<string, unknown>;
      call: () => Mock;
      args: unknown[];
    }[] = [
      {
        action: 'start-sighting',
        fields: { timerStartAt: now, timerDurationSeconds: 900 },
        call: () => progression.startSighting,
        args: [expect.objectContaining({ timerStartAt: now, timerDurationSeconds: 900 }), expect.any(Function)],
      },
      { action: 'end-sighting', fields: {}, call: () => progression.endSighting, args: [expect.any(Function)] },
      {
        action: 'start-match',
        fields: { timerStartAt: now, timerDurationSeconds: 3600 },
        call: () => progression.startMatch,
        args: [expect.objectContaining({ timerStartAt: now, timerDurationSeconds: 3600 }), expect.any(Function)],
      },
      {
        action: 'advance-series',
        fields: { stageIndex: 1, fromSeriesIndex: 0, resumeOnly: true },
        call: () => progression.advanceSeries,
        args: [
          expect.objectContaining({ stageIndex: 1, fromSeriesIndex: 0, resumeOnly: true }),
          expect.any(Function),
          expect.any(Function),
        ],
      },
      { action: 'finish-competition', fields: {}, call: () => progression.finish, args: [] },
      {
        action: 'timer-started',
        fields: { timerScope: 'STAGE', timerStartAt: now, timerDurationSeconds: 600, stageIndex: 0, seriesIndex: null },
        call: () => progression.timerStarted,
        args: [expect.objectContaining({ timerStartAt: now, timerDurationSeconds: 600 }), expect.any(Function)],
      },
      {
        action: 'timer-expired',
        fields: { timerScope: 'STAGE', stageIndex: 0, seriesIndex: null, expiredAt: now },
        call: () => progression.timerExpired,
        args: [expect.any(Function)],
      },
      {
        action: 'start-shoot-off',
        fields: {
          runId: RUN_ID,
          iteration: 1,
          timerStartAt: now,
          timerDurationSeconds: 50,
          shotsPerLane: 1,
          targetLaneIds: [LANE_ID, OTHER_LANE_ID],
        },
        call: () => shootOff.start,
        args: [
          expect.objectContaining({ commandId: COMMAND_ID, runId: RUN_ID, targetLaneIds: [LANE_ID, OTHER_LANE_ID] }),
          expect.any(Function),
          expect.any(Function),
        ],
      },
      {
        action: 'stop-shoot-off',
        fields: { runId: RUN_ID, iteration: 1, targetLaneIds: [LANE_ID, OTHER_LANE_ID] },
        call: () => shootOff.stop,
        args: [expect.objectContaining({ runId: RUN_ID, iteration: 1 })],
      },
      {
        action: 'start-timed-target',
        fields: { programId: 'P25_MATCH_PRECISION_240', purpose: 'MATCH', stageIndex: 1, seriesIndex: 0, loadAt: now },
        call: () => timedTarget.start,
        args: [
          expect.objectContaining({
            commandId: COMMAND_ID,
            programId: 'P25_MATCH_PRECISION_240',
            purpose: 'MATCH',
            loadAt: now,
          }),
          expect.any(Function),
        ],
      },
      {
        action: 'record-timed-target-unload',
        fields: { sequenceId: SEQUENCE_ID, observedAt: now, officialName: 'Range Officer', targetLaneIds: [LANE_ID] },
        call: () => timedTarget.recordUnload,
        args: [
          expect.objectContaining({
            commandId: COMMAND_ID,
            sequenceId: SEQUENCE_ID,
            observedAt: now,
            officialName: 'Range Officer',
          }),
        ],
      },
      {
        action: 'cancel-timed-target',
        fields: { sequenceId: SEQUENCE_ID, reason: 'Range interruption' },
        call: () => timedTarget.cancel,
        args: [expect.objectContaining({ sequenceId: SEQUENCE_ID, reason: 'Range interruption' })],
      },
    ];

    it.each(calls)('passes $action to its service and acknowledges it', async ({ action, fields, call, args }) => {
      await sendMessage(action, buildCommand(fields));

      expect(call()).toHaveBeenCalledExactlyOnceWith(COMPETITION_ID, ...args);
      expect(lastAcknowledgement()).toMatchObject({ status: 'done' });
    });

    it('publishes the final snapshots after the competition finished', async () => {
      await sendMessage('finish-competition', buildCommand());

      expect(vi.mocked(scorePublisher.publishCurrentScore).mock.invocationCallOrder[0]).toBeGreaterThan(
        progression.finish.mock.invocationCallOrder[0]!,
      );
    });

    it('acknowledges the error a service reports', async () => {
      progression.endSighting.mockRejectedValueOnce(new Error('end-sighting failed'));

      await sendMessage('end-sighting', buildCommand());

      expectExecutionFailure('end-sighting failed');
    });

    it('asks the progression whether an interrupted advance-series continues the stage', async () => {
      const interruption = { interruptionId: OTHER_LANE_ID, status: 'RUNNING_MATCH' } as ReturnType<
        ICompetitionInterruptionControl['get']
      >;
      vi.mocked(interruptionControl.get).mockReturnValue(interruption);
      progression.continuesInterruptedStage.mockResolvedValueOnce(true);

      await sendMessage('advance-series', buildCommand({ stageIndex: 1, fromSeriesIndex: 0 }));

      expect(progression.continuesInterruptedStage).toHaveBeenCalledWith(
        COMPETITION_ID,
        expect.objectContaining({ stageIndex: 1, fromSeriesIndex: 0 }),
        interruption,
      );
      expect(progression.advanceSeries).toHaveBeenCalledOnce();
      expect(lastAcknowledgement()).toMatchObject({ status: 'done' });
    });

    it('does not ask the progression to continue an interrupted stage for any other action', async () => {
      vi.mocked(interruptionControl.get).mockReturnValue({
        interruptionId: OTHER_LANE_ID,
        status: 'RUNNING_MATCH',
      } as ReturnType<ICompetitionInterruptionControl['get']>);

      await sendMessage('start-match', buildCommand({ timerStartAt: now, timerDurationSeconds: 3600 }));

      expect(progression.continuesInterruptedStage).not.toHaveBeenCalled();
      expect(progression.startMatch).not.toHaveBeenCalled();
      expect(lastAcknowledgement()).toMatchObject({ status: 'error', error: { code: 'MQTT_LANE_INTERRUPTED' } });
    });
  });

  describe('finish-competition', () => {
    it('flushes the final retained state and score after finishing the competition', async () => {
      await sendMessage('finish-competition', buildCommand());

      expect(commandBus.execute).toHaveBeenCalled();
      expect(competitionStatePublisher.publishCurrentState).toHaveBeenCalledWith(COMPETITION_ID, COMMAND_ID);
      expect(scorePublisher.publishCurrentScore).toHaveBeenCalledWith(COMPETITION_ID, COMMAND_ID);
    });

    it('does not acknowledge completion until the final retained score is published', async () => {
      let resolveScore!: () => void;
      vi.mocked(scorePublisher.publishCurrentScore).mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveScore = resolve;
        }),
      );
      await handler.subscribeToCompetition(COMPETITION_ID);

      mqttClient.emitMessage(
        `saika/competition/${COMPETITION_ID}/command/finish-competition`,
        Buffer.from(JSON.stringify(buildCommand())),
      );
      await vi.waitFor(() => {
        expect(scorePublisher.publishCurrentScore).toHaveBeenCalledWith(COMPETITION_ID, COMMAND_ID);
      });

      const acknowledgementStatuses = () =>
        vi
          .mocked(mqttClient.publish)
          .mock.calls.filter((call) => (call[0] as string).includes('/acknowledgement/'))
          .map((call) => JSON.parse(call[1] as string).status as string);
      expect(acknowledgementStatuses()).toEqual(['executing']);

      resolveScore();
      await vi.waitFor(() => {
        expect(acknowledgementStatuses()).toEqual(['executing', 'done']);
      });
    });

    it('returns an error acknowledgement when the final retained score cannot be published', async () => {
      vi.mocked(scorePublisher.publishCurrentScore).mockRejectedValueOnce(new Error('broker unavailable'));

      await sendMessage('finish-competition', buildCommand());

      const acknowledgementCalls = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => (call[0] as string).includes('/acknowledgement/'));
      expect(JSON.parse(acknowledgementCalls[1]![1] as string)).toMatchObject({
        status: 'error',
        error: { message: 'broker unavailable' },
      });
    });

    it('flushes retained data when retrying an already-finished competition', async () => {
      const alreadyFinished = Object.assign(new Error('already finished'), {
        code: 'COMPETITION_ALREADY_FINISHED',
      });
      vi.mocked(commandBus.execute).mockRejectedValueOnce(alreadyFinished);

      await sendMessage('finish-competition', buildCommand());

      expect(scorePublisher.publishCurrentScore).toHaveBeenCalledWith(COMPETITION_ID, COMMAND_ID);
      const acknowledgementCalls = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => (call[0] as string).includes('/acknowledgement/'));
      expect(JSON.parse(acknowledgementCalls[1]![1] as string)).toMatchObject({ status: 'done' });
    });

    it('reports a failed finish without publishing the final snapshots', async () => {
      vi.mocked(commandBus.execute).mockRejectedValueOnce(new Error('finish failed'));

      await sendMessage('finish-competition', buildCommand());

      expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
      expect(scorePublisher.publishCurrentScore).not.toHaveBeenCalled();
      expectExecutionFailure('finish failed');
    });
  });

  describe('active Lane interruption', () => {
    beforeEach(() => {
      vi.mocked(interruptionControl.get).mockReturnValue({
        interruptionId: 'e5555555-5555-4555-a555-555555555555',
        status: 'PAUSED',
      } as ReturnType<ICompetitionInterruptionControl['get']>);
    });

    it('acknowledges but ignores the shared timer expiry', async () => {
      await sendMessage(
        'timer-expired',
        buildCommand({
          timerScope: 'STAGE',
          stageIndex: 0,
          seriesIndex: null,
          expiredAt: new Date().toISOString(),
        }),
      );

      expect(timerService.expire).not.toHaveBeenCalled();
      const acknowledgement = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(acknowledgement.status).toBe('done');
    });

    it('rejects a shared progress command so the Director can retry after recovery', async () => {
      await sendMessage('advance-series', buildCommand({ stageIndex: 0, fromSeriesIndex: 0 }));

      const acknowledgement = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(acknowledgement).toMatchObject({
        status: 'error',
        error: { code: 'MQTT_LANE_INTERRUPTED' },
      });
    });
  });

  describe('command gates', () => {
    let safetyStopped: boolean;

    function acknowledgements(): { status: string; error?: { code: string; message: string } }[] {
      return vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => (call[0] as string).includes('/acknowledgement'))
        .map((call) => JSON.parse(call[1] as string));
    }

    beforeEach(() => {
      safetyStopped = true;
      handler = createHandler({
        safetyStopControl: {
          isStopped: () => safetyStopped,
          getState: () => ({ safetyStopId: 'stop-1' }) as ReturnType<ILaneSafetyStopControl['getState']>,
        },
      });
      vi.mocked(interruptionControl.get).mockReturnValue({
        interruptionId: 'e5555555-5555-4555-a555-555555555555',
        status: 'PAUSED',
      } as ReturnType<ICompetitionInterruptionControl['get']>);
    });

    it('acknowledges an ignored timer expiry without effect during a safety stop and an interruption', async () => {
      await sendMessage(
        'timer-expired',
        buildCommand({ timerScope: 'STAGE', stageIndex: 0, seriesIndex: null, expiredAt: new Date().toISOString() }),
      );
      expect(timerService.expire).not.toHaveBeenCalled();
      expect(competitionRepository.findById).not.toHaveBeenCalled();
      expect(acknowledgements().map((ack) => ack.status)).toEqual(['executing', 'done']);
    });

    it('reports the safety stop before the interruption', async () => {
      await sendMessage('advance-series', buildCommand({ stageIndex: 0, fromSeriesIndex: 0 }));
      expect(competitionRepository.findById).not.toHaveBeenCalled();
      expect(acknowledgements()).toEqual([
        expect.objectContaining({ status: 'executing' }),
        expect.objectContaining({
          status: 'error',
          error: {
            code: 'MQTT_COMMAND_EXECUTION_FAILED',
            message: 'Safety stop stop-1 is active; advance-series is blocked',
          },
        }),
      ]);
    });

    it('reports the interruption of an action that runs during a safety stop', async () => {
      await sendMessage('finish-competition', buildCommand());
      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(acknowledgements().at(-1)).toEqual(
        expect.objectContaining({
          status: 'error',
          error: {
            code: 'MQTT_LANE_INTERRUPTED',
            message:
              'Cannot apply finish-competition while Lane interruption e5555555-5555-4555-a555-555555555555 is active',
          },
        }),
      );
    });

    it('runs a closing action during a safety stop and an interruption', async () => {
      await sendMessage(
        'stop-shoot-off',
        buildCommand({ runId: RUN_ID, iteration: 1, targetLaneIds: [LANE_ID, OTHER_LANE_ID] }),
      );
      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, RUN_ID, 1);
      expect(acknowledgements().map((ack) => ack.status)).toEqual(['executing', 'done']);
    });

    it('ignores a timer expiry during an interruption alone', async () => {
      safetyStopped = false;
      await sendMessage(
        'timer-expired',
        buildCommand({ timerScope: 'STAGE', stageIndex: 0, seriesIndex: null, expiredAt: new Date().toISOString() }),
      );
      expect(timerService.expire).not.toHaveBeenCalled();
      expect(acknowledgements().map((ack) => ack.status)).toEqual(['executing', 'done']);
    });
  });

  it.each(['end-sighting', 'timer-started', 'timer-expired', 'advance-series'] as const)(
    'cancels %s if the Lane leaves during the competition lookup',
    async (action) => {
      const now = new Date().toISOString();
      const stage = { timerScope: 'STAGE', stageIndex: 0, seriesIndex: null };
      const fields = {
        'end-sighting': {},
        'timer-started': { ...stage, timerStartAt: now, timerDurationSeconds: 600 },
        'timer-expired': { ...stage, expiredAt: now },
        'advance-series': { stageIndex: 1, fromSeriesIndex: 0 },
      };
      if (action === 'advance-series') competitionState = createCompetitionState('SERIES_COMPLETE', 1, 0);
      vi.mocked(competitionRepository.findById).mockImplementationOnce(async () => {
        await handler.unsubscribeFromCompetition();
        return competitionState;
      });

      await sendMessage(action, buildCommand(fields[action]));

      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(timerService.startAt).not.toHaveBeenCalled();
      expect(timerService.expire).not.toHaveBeenCalled();
      expect(lastAcknowledgement()).toMatchObject({ status: 'error', error: { code: 'MQTT_NOT_IN_COMPETITION' } });
    },
  );

  it.each(['waiting', 'loading', 'replaced'] as const)(
    'rejects timer-started when the subscription ends before the clock starts (%s)',
    async (step) => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      const repository = createMockCompetitionRepository();
      const active = buildCompetitionState({ id: COMPETITION_ID }).startStage();
      vi.mocked(repository.findById).mockResolvedValue(active);
      competitionRepository = repository;
      timerService = new LaneTimerService(repository, createMockEventBus(), createMockStorage());
      handler = createHandler();

      await sendMessage(
        'timer-started',
        buildCommand({
          timerScope: 'STAGE',
          timerStartAt: new Date(Date.now() + 2_000).toISOString(),
          timerDurationSeconds: 600,
          stageIndex: 0,
          seriesIndex: null,
        }),
      );
      expect(lastAcknowledgement().status).toBe('executing');
      if (step === 'loading') {
        vi.mocked(repository.findById).mockImplementationOnce(async () => {
          await handler.unsubscribeFromCompetition();
          return active;
        });
      } else {
        await handler.unsubscribeFromCompetition();
        await handler.subscribeToCompetition(COMPETITION_ID);
        if (step === 'replaced') timerService.start(COMPETITION_ID, 30, 30);
      }

      await vi.advanceTimersByTimeAsync(2_000);

      const clock = timerService.sample(COMPETITION_ID);
      const replacement = expect.objectContaining({ running: true, remainingMs: 28_000 });
      expect(clock).toEqual(step === 'replaced' ? replacement : null);
      expect(lastAcknowledgement()).toMatchObject({ status: 'error', error: { code: 'MQTT_NOT_IN_COMPETITION' } });
    },
  );

  it('does not activate a stage before the synchronized start time', async () => {
    competitionState = createCompetitionState('IDLE', 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-24T10:00:00.000Z'));
    await handler.subscribeToCompetition(COMPETITION_ID);
    const command = buildCommand({
      commandId: 'd4444444-4444-4444-a444-444444444444',
      timerStartAt: '2026-02-24T10:00:03.000Z',
      timerDurationSeconds: 600,
    });

    mqttClient.emitMessage(
      `saika/competition/${COMPETITION_ID}/command/start-sighting`,
      Buffer.from(JSON.stringify(command)),
    );
    await vi.advanceTimersByTimeAsync(2_999);
    expect(commandBus.execute).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(commandBus.execute).toHaveBeenCalledOnce();
    expect(timerService.startAt).toHaveBeenCalled();
  });

  describe('start commands waiting for their start time', () => {
    type WaitingAction = 'start-sighting' | 'start-match' | 'advance-series' | 'start-shoot-off';
    const WAITING_COMMAND_ID = 'd5555555-5555-4555-a555-555555555555';
    const waiting: Record<WaitingAction, { state: () => CompetitionState; fields: Record<string, unknown> }> = {
      'start-sighting': { state: () => createCompetitionState('IDLE', 0, 0), fields: { timerDurationSeconds: 600 } },
      'start-match': {
        state: () => createCompetitionState('SERIES_COMPLETE', 0, 0),
        fields: { timerDurationSeconds: 600 },
      },
      'advance-series': {
        state: () => createCompetitionState('SERIES_ENTERED', 1, 1),
        fields: { stageIndex: 1, fromSeriesIndex: 0, timerDurationSeconds: 600 },
      },
      'start-shoot-off': {
        state: () =>
          CompetitionState.reconstruct({
            id: COMPETITION_ID,
            sessionId: 'd4444444-4444-4444-a444-444444444444',
            config: { ...BR60S.config, name: 'Final' },
            phase: 'SERIES_COMPLETE',
            currentStageIndex: 0,
            currentSeriesIndex: 0,
            seriesShotCount: 0,
            timer: Timer.create(0),
            startedAt: null,
            finishedAt: null,
          }),
        fields: {
          runId: RUN_ID,
          iteration: 1,
          timerDurationSeconds: 50,
          shotsPerLane: 1,
          targetLaneIds: [LANE_ID, OTHER_LANE_ID],
        },
      },
    };
    const actions = Object.keys(waiting) as WaitingAction[];

    async function receiveWaitingStart(action: WaitingAction) {
      competitionState = waiting[action].state();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-02-24T10:00:00.000Z'));
      await handler.subscribeToCompetition(COMPETITION_ID);
      const command = buildCommand({
        commandId: WAITING_COMMAND_ID,
        timerStartAt: '2026-02-24T10:00:03.000Z',
        ...waiting[action].fields,
      });
      mqttClient.emitMessage(
        `saika/competition/${COMPETITION_ID}/command/${action}`,
        Buffer.from(JSON.stringify(command)),
      );
      await vi.advanceTimersByTimeAsync(1_000);
    }

    function expectNothingStarted() {
      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(timerService.startAt).not.toHaveBeenCalled();
      expect(shootOffControl.open).not.toHaveBeenCalled();
    }

    function stopShootOff(changes: Record<string, unknown> = {}) {
      const stop = buildCommand({ runId: RUN_ID, iteration: 1, targetLaneIds: [LANE_ID, OTHER_LANE_ID], ...changes });
      mqttClient.emitMessage(
        `saika/competition/${COMPETITION_ID}/command/stop-shoot-off`,
        Buffer.from(JSON.stringify(stop)),
      );
    }

    it.each(['start', 'stop', 'neither'])(
      'withdraws a scheduled shoot-off on STOP (delayed ACK: %s)',
      async (delayed) => {
        let release!: () => void;
        const sent = new Promise<void>((resolve) => {
          release = resolve;
        });
        if (delayed === 'start') vi.mocked(mqttClient.publish).mockImplementationOnce(() => sent);
        await receiveWaitingStart('start-shoot-off');
        if (delayed === 'stop') vi.mocked(mqttClient.publish).mockImplementationOnce(() => sent);
        stopShootOff();
        await vi.advanceTimersByTimeAsync(0);
        expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, RUN_ID, 1);
        expect(vi.getTimerCount()).toBe(0);
        release();
        await vi.advanceTimersByTimeAsync(5_000);
        expectNothingStarted();
        const acknowledgements = vi
          .mocked(mqttClient.publish)
          .mock.calls.filter(([topic]) => topic.includes('/acknowledgement/'))
          .map(([, payload]) => JSON.parse(payload as string) as { commandId: string; status: string });
        const statuses = (id: string) =>
          acknowledgements.filter((ack) => ack.commandId === id).map((ack) => ack.status);
        expect(statuses(WAITING_COMMAND_ID)).toEqual(['executing', 'error']);
        expect(statuses(COMMAND_ID)).toEqual(['executing', 'done']);
      },
    );

    it.each([{ runId: OTHER_LANE_ID }, { iteration: 2 }, { targetLaneIds: [OTHER_LANE_ID, COMMAND_ID] }])(
      'keeps the pending shoot-off for an unrelated stop (%o)',
      async (changes) => {
        await receiveWaitingStart('start-shoot-off');
        stopShootOff(changes);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(shootOffControl.open).toHaveBeenCalledOnce();
      },
    );

    it('allows a later retry of the same round, even if the earlier STOP is redelivered', async () => {
      await receiveWaitingStart('start-shoot-off');
      stopShootOff();
      const retry = buildCommand({
        commandId: 'd6666666-6666-4666-a666-666666666666',
        timerStartAt: '2026-02-24T10:00:04.000Z',
        ...waiting['start-shoot-off'].fields,
      });
      mqttClient.emitMessage(
        `saika/competition/${COMPETITION_ID}/command/start-shoot-off`,
        Buffer.from(JSON.stringify(retry)),
      );
      stopShootOff();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(shootOffControl.close).toHaveBeenCalledOnce();
      expect(shootOffControl.open).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ runId: RUN_ID, iteration: 1, timerStartAt: retry.timerStartAt }),
      );
    });

    /** The command was accepted, then refused once, and never reported done. */
    function expectCancelledAcknowledgements() {
      const acknowledgements = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter(([topic]) => topic.includes('/acknowledgement/'))
        .map(([, payload]) => JSON.parse(payload as string) as { status: string; error?: { code: string } });
      expect(acknowledgements).toEqual([
        expect.objectContaining({ commandId: WAITING_COMMAND_ID, status: 'executing' }),
        expect.objectContaining({
          commandId: WAITING_COMMAND_ID,
          status: 'error',
          error: expect.objectContaining({ code: 'MQTT_NOT_IN_COMPETITION' }),
        }),
      ]);
    }

    it.each(actions)('does not run %s early if the wall clock rolls back while waiting', async (action) => {
      await receiveWaitingStart(action);
      vi.setSystemTime(Date.now() - 10_000);
      await vi.advanceTimersByTimeAsync(11_999);
      expectNothingStarted();
      await vi.advanceTimersByTimeAsync(1);
      const starts =
        vi.mocked(commandBus.execute).mock.calls.length + vi.mocked(shootOffControl.open).mock.calls.length;
      expect(starts).toBeGreaterThan(0);
    });

    it.each(actions)('runs %s at its start time while the Lane stays in the competition', async (action) => {
      await receiveWaitingStart(action);
      expectNothingStarted();

      await vi.advanceTimersByTimeAsync(2_000);

      const started =
        vi.mocked(commandBus.execute).mock.calls.length + vi.mocked(shootOffControl.open).mock.calls.length;
      expect(started).toBeGreaterThan(0);
    });

    it.each(actions)(
      'does not run a pending %s after the Lane leaves the competition or disconnects',
      async (action) => {
        await receiveWaitingStart(action);

        await handler.unsubscribeFromCompetition();
        await vi.advanceTimersByTimeAsync(5_000);

        expectNothingStarted();
        expect(vi.getTimerCount()).toBe(0);
        expectCancelledAcknowledgements();
      },
    );

    it.each(['start-sighting', 'start-match'] as const)(
      'does not run %s when the Lane leaves just after the start time, during the competition lookup',
      async (action) => {
        let leaveOnLookup = false;
        competitionRepository = {
          findById: vi.fn(async () => {
            if (leaveOnLookup) void handler.unsubscribeFromCompetition();
            return competitionState;
          }),
        };
        handler = createHandler();
        await receiveWaitingStart(action);
        leaveOnLookup = true;

        await vi.advanceTimersByTimeAsync(5_000);

        expectNothingStarted();
        expectCancelledAcknowledgements();
      },
    );

    it.each(['start-sighting', 'start-match', 'advance-series'] as const)(
      'does not arm the %s timer when the Lane leaves during its final clock lookup',
      async (action) => {
        const clockRepository = createMockCompetitionRepository();
        const active = buildCompetitionState({ id: COMPETITION_ID }).startStage();
        vi.mocked(clockRepository.findById).mockImplementationOnce(async () => {
          await handler.unsubscribeFromCompetition();
          return active;
        });
        const storage = createMockStorage();
        timerService = new LaneTimerService(clockRepository, createMockEventBus(), storage);
        handler = createHandler();
        await receiveWaitingStart(action);
        await vi.advanceTimersByTimeAsync(2_000);

        expect(clockRepository.findById).toHaveBeenCalledOnce();
        expect(timerService.sample(COMPETITION_ID)).toBeNull();
        expect(storage.has('competitionClock')).toBe(false);
        expectCancelledAcknowledgements();
      },
    );

    it('does not open the first match series if the Lane leaves while advancing the stage', async () => {
      await receiveWaitingStart('start-match');
      vi.mocked(commandBus.execute).mockImplementationOnce(() => handler.unsubscribeFromCompetition());

      await vi.advanceTimersByTimeAsync(2_000);

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(timerService.startAt).not.toHaveBeenCalled();
      expectCancelledAcknowledgements();
    });

    it.each(actions)('cancels %s if the Lane rejoins while the executing ACK is pending', async (action) => {
      let release!: () => void;
      const sent = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.mocked(mqttClient.publish).mockImplementationOnce(() => sent);
      await receiveWaitingStart(action);
      expect(mqttClient.publish).toHaveBeenCalledTimes(1);
      await handler.unsubscribeFromCompetition();
      await handler.subscribeToCompetition(COMPETITION_ID);
      release();
      await vi.advanceTimersByTimeAsync(5000);
      expectNothingStarted();
      expect(vi.getTimerCount()).toBe(0);
      expectCancelledAcknowledgements();
    });

    it.each([
      { action: 'end-sighting', fields: {} },
      { action: 'finish-competition', fields: {} },
      {
        action: 'start-timed-target',
        fields: {
          programId: 'P25_MATCH_PRECISION_240',
          purpose: 'MATCH',
          stageIndex: 1,
          seriesIndex: 0,
          loadAt: '2026-02-24T10:00:00.000Z',
        },
      },
    ] as const)(
      'cancels non-timerStartAt command $action if the Lane leaves while the executing ACK is pending',
      async ({ action, fields }) => {
        const timedTarget = {
          start: vi.fn().mockResolvedValue(undefined),
          recordUnload: vi.fn(),
          cancel: vi.fn(),
        } as unknown as DirectorTimedTarget;
        handler = createHandler({ timedTarget });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-02-24T10:00:00.000Z'));

        let release!: () => void;
        const sent = new Promise<void>((resolve) => {
          release = resolve;
        });
        vi.mocked(mqttClient.publish).mockImplementationOnce(() => sent);
        await handler.subscribeToCompetition(COMPETITION_ID);

        mqttClient.emitMessage(
          `saika/competition/${COMPETITION_ID}/command/${action}`,
          Buffer.from(JSON.stringify(buildCommand({ commandId: WAITING_COMMAND_ID, ...fields }))),
        );
        await flushPromises();
        expect(mqttClient.publish).toHaveBeenCalledTimes(1);

        await handler.unsubscribeFromCompetition();
        release();
        await flushPromises();

        expect(commandBus.execute).not.toHaveBeenCalled();
        expect(timedTarget.start).not.toHaveBeenCalled();
        expectCancelledAcknowledgements();
      },
    );

    it('does not run a pending start of the previous competition after joining again', async () => {
      await receiveWaitingStart('start-sighting');

      await handler.subscribeToCompetition(COMPETITION_ID);
      await vi.advanceTimersByTimeAsync(5_000);

      expectNothingStarted();
      expectCancelledAcknowledgements();
    });

    it.each(actions)('does not run a pending %s when safety STOP activates during the wait', async (action) => {
      const latch = createSafetyLatch();
      handler = createHandler({ safetyStopControl: latch.control });
      await receiveWaitingStart(action);

      latch.raise();
      await vi.advanceTimersByTimeAsync(2_000);

      expectNothingStarted();
      expectExecutionFailure(`Safety stop stop-1 is active; ${action} is blocked`);
    });

    it.each(actions)('does not reinstate a pending %s on safety clearance', async (action) => {
      let cleared: ReturnType<ILaneSafetyStopControl['getState']> = null;
      handler = createHandler({ safetyStopControl: { isStopped: () => false, getState: () => cleared } });
      await receiveWaitingStart(action);
      cleared = { safetyStopId: 'stop-1', status: 'CLEAR', clearedAt: new Date() } as ReturnType<
        ILaneSafetyStopControl['getState']
      >;
      await vi.advanceTimersByTimeAsync(2_000);
      expectNothingStarted();
      expect(lastAcknowledgement()).toMatchObject({ status: 'error', error: { code: 'LANE_TIMER_RUN_BLOCKED' } });
    });

    it.each(actions)('refuses a pending %s when an interruption arrives during the wait', async (action) => {
      await receiveWaitingStart(action);

      vi.mocked(interruptionControl.get).mockReturnValue({
        interruptionId: OTHER_LANE_ID,
        status: 'PAUSED',
      } as ReturnType<ICompetitionInterruptionControl['get']>);
      await vi.advanceTimersByTimeAsync(2_000);

      expectNothingStarted();
      expect(lastAcknowledgement()).toMatchObject({
        status: 'error',
        error: { code: 'MQTT_LANE_INTERRUPTED' },
      });
    });
  });

  describe('idempotency', () => {
    it('skips duplicate commandId', async () => {
      const cmd = buildCommand();

      await handler.subscribeToCompetition(COMPETITION_ID);
      const topic = `saika/competition/${COMPETITION_ID}/command/end-sighting`;

      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(cmd)));
      await flushPromises();
      expect(commandBus.execute).toHaveBeenCalledTimes(1);

      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(cmd)));
      await flushPromises();
      expect(commandBus.execute).toHaveBeenCalledTimes(1);
    });
  });

  describe('2-phase ACK', () => {
    it('sends executing then done ACK on success', async () => {
      await sendMessage('end-sighting', buildCommand());

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement/'));

      expect(ackCalls.length).toBe(2);

      const executingAck = JSON.parse(ackCalls[0]![1] as string);
      expect(executingAck.status).toBe('executing');

      const doneAck = JSON.parse(ackCalls[1]![1] as string);
      expect(doneAck.status).toBe('done');
    });

    it('sends executing then error ACK on failure', async () => {
      (commandBus.execute as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('command failed'));

      await sendMessage('end-sighting', buildCommand());

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement/'));

      expect(ackCalls.length).toBe(2);
      const errorAck = JSON.parse(ackCalls[1]![1] as string);
      expect(errorAck.status).toBe('error');
      expect(errorAck.error).toBeDefined();
    });
  });

  describe('unknown action', () => {
    it('sends error ACK for unknown action', async () => {
      await sendMessage('unknown-action', buildCommand());

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCall = publishCalls.find((call: unknown[]) => (call[0] as string).includes('/acknowledgement/'));
      const ackPayload = JSON.parse(ackCall![1] as string);
      expect(ackPayload.status).toBe('error');
      expect(ackPayload.error.code).toBe('MQTT_UNKNOWN_COMMAND_ACTION');
    });
  });

  describe('validation failure', () => {
    it('sends error ACK for invalid payload', async () => {
      const cmd = { commandId: 'not-a-uuid', issuedBy: 'test', issuedAt: 'invalid-date' };

      await sendMessage('start-sighting', cmd);

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCall = publishCalls.find((call: unknown[]) => (call[0] as string).includes('/acknowledgement/'));
      const ackPayload = JSON.parse(ackCall![1] as string);
      expect(ackPayload.status).toBe('error');
      expect(ackPayload.error.code).toBe('MQTT_COMMAND_VALIDATION_FAILED');
    });
  });

  describe('clock drift detection', () => {
    const fakeFlush = async () => {
      vi.advanceTimersByTime(50);
      await vi.runAllTimersAsync();
    };

    it('adds warning to done ACK when drift > 5s', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-02-24T10:00:10.000Z'));

      const cmd = buildCommand({
        issuedAt: '2026-02-24T10:00:00.000Z',
        timerStartAt: '2026-02-24T10:00:00.000Z',
        timerDurationSeconds: 900,
      });

      await handler.subscribeToCompetition(COMPETITION_ID);
      const topic = `saika/competition/${COMPETITION_ID}/command/start-sighting`;
      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(cmd)));
      await fakeFlush();

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement/'));

      expect(ackCalls.length).toBe(2);
      const doneAck = JSON.parse(ackCalls[1]![1] as string);
      expect(doneAck.status).toBe('done');
      expect(doneAck.warning).toBe('clock_drift_detected');

      vi.useRealTimers();
    });

    it('rejects a stale command when issuedAt drift is greater than 30s', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-02-24T10:01:00.000Z'));

      const cmd = buildCommand({
        commandId: 'd4444444-4444-4444-a444-444444444444',
        issuedAt: '2026-02-24T10:00:00.000Z',
        timerStartAt: '2026-02-24T10:01:00.000Z',
        timerDurationSeconds: 900,
      });

      await handler.subscribeToCompetition(COMPETITION_ID);
      const topic = `saika/competition/${COMPETITION_ID}/command/start-match`;
      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(cmd)));
      await fakeFlush();

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement/'));

      // Should only have error ACK, no executing ACK
      expect(ackCalls.length).toBe(1);
      const errorAck = JSON.parse(ackCalls[0]![1] as string);
      expect(errorAck.status).toBe('error');
      expect(errorAck.error.code).toBe('MQTT_CLOCK_OUT_OF_SYNC');

      // commandBus should NOT have been called
      expect(commandBus.execute).not.toHaveBeenCalled();

      vi.useRealTimers();
    });

    it('accepts a targeted sighting retry with a past timerStartAt when issuedAt is current', async () => {
      competitionState = createCompetitionState('IDLE', 0, 0);
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-02-24T10:01:00.000Z'));

      const cmd = buildCommand({
        commandId: 'd4444444-4444-4444-a444-444444444444',
        issuedAt: '2026-02-24T10:01:00.000Z',
        timerStartAt: '2026-02-24T10:00:00.000Z',
        timerDurationSeconds: 900,
        targetLaneIds: [LANE_ID],
      });

      await handler.subscribeToCompetition(COMPETITION_ID);
      const topic = `saika/competition/${COMPETITION_ID}/command/start-sighting`;
      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(cmd)));
      await fakeFlush();

      expect(timerService.startAt).toHaveBeenCalledWith(
        COMPETITION_ID,
        '2026-02-24T10:00:00.000Z',
        900,
        expect.any(Function),
      );
      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement/'));
      expect(JSON.parse(ackCalls.at(-1)![1] as string)).toMatchObject({ status: 'done' });

      vi.useRealTimers();
    });

    it('no warning when drift < 5s', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-02-24T10:00:02.000Z'));

      const cmd = buildCommand({
        commandId: 'e5555555-5555-4555-a555-555555555555',
        issuedAt: '2026-02-24T10:00:00.000Z',
        timerStartAt: '2026-02-24T10:00:00.000Z',
        timerDurationSeconds: 900,
      });

      await handler.subscribeToCompetition(COMPETITION_ID);
      const topic = `saika/competition/${COMPETITION_ID}/command/start-sighting`;
      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(cmd)));
      await fakeFlush();

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement/'));

      expect(ackCalls.length).toBe(2);
      const doneAck = JSON.parse(ackCalls[1]![1] as string);
      expect(doneAck.status).toBe('done');
      expect(doneAck.warning).toBeUndefined();

      vi.useRealTimers();
    });

    it('does not check drift for non-timer actions', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-02-24T10:05:00.000Z'));

      const cmd = buildCommand({
        commandId: 'f6666666-6666-4666-a666-666666666666',
      });

      await handler.subscribeToCompetition(COMPETITION_ID);
      const topic = `saika/competition/${COMPETITION_ID}/command/end-sighting`;
      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(cmd)));
      await fakeFlush();

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement/'));

      expect(ackCalls.length).toBe(2);
      const doneAck = JSON.parse(ackCalls[1]![1] as string);
      expect(doneAck.status).toBe('done');

      vi.useRealTimers();
    });
  });
  it('propagates connected unsubscribe failures and permits a retry', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);
    vi.mocked(mqttClient.unsubscribe).mockRejectedValueOnce(new Error('unsubscribe failed'));
    await expect(handler.unsubscribeFromCompetition()).rejects.toThrow('unsubscribe failed');
    await expect(handler.unsubscribeFromCompetition()).resolves.toBeUndefined();
    expect(mqttClient.unsubscribe).toHaveBeenCalledTimes(2);
  });

  it('tolerates unsubscribe failures after transport disconnection', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);
    vi.mocked(mqttClient.isConnected).mockReturnValue(false);
    vi.mocked(mqttClient.unsubscribe).mockRejectedValueOnce(new Error('disconnected'));
    await expect(handler.unsubscribeFromCompetition()).resolves.toBeUndefined();
  });
});
