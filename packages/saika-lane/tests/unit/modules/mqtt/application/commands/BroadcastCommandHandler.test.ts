// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('@/shared/errors/ErrorCatalog', () => ({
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
import type { RoundConfig } from '@/main/modules/competition/domain/CompetitionTypeDefinition';
import { BR60S, P25, P25_FINAL, RFPM_FINAL } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import { Timer } from '@/main/modules/competition/domain/Timer';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import type { ICompetitionShootOffControl } from '@/main/modules/competition-shoot-off';
import { BroadcastCommandHandler } from '@/main/modules/mqtt/application/commands/BroadcastCommandHandler';
import { CommandIdempotencyGuard } from '@/main/modules/mqtt/application/commands/CommandIdempotencyGuard';
import { LaneCommandProcessor } from '@/main/modules/mqtt/application/commands/LaneCommandProcessor';
import type { LaneCompetitionStatePublisher } from '@/main/modules/mqtt/application/LaneCompetitionStatePublisher';
import type { LaneScorePublisher } from '@/main/modules/mqtt/application/LaneScorePublisher';
import { CommandAuthorizationPolicy } from '@/main/modules/mqtt/domain/CommandAuthorizationPolicy';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { ITimedTargetControl } from '@/main/modules/timed-target';

import { buildCompetitionState } from '../../../../../helpers/factories';
import { flushPromises } from '../../../../../helpers/flushPromises';
import {
  createMockCommandBus,
  createMockMqttClient,
  createMockTimerService,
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

/** The round with no target scoring profile on the round or any stage. */
function withoutTargetProfiles(config: RoundConfig): RoundConfig {
  return {
    ...config,
    targetProfileId: undefined,
    stages: config.stages.map((stage) => ({ ...stage, targetProfileId: undefined })),
  };
}

/** A safety latch that stays clear until the test raises it. */
function safetyLatch() {
  let stopped = false;
  return {
    control: {
      isStopped: () => stopped,
      getState: () => ({ safetyStopId: 'stop-1' }) as ReturnType<ILaneSafetyStopControl['getState']>,
    },
    raise: () => {
      stopped = true;
    },
  };
}

describe('BroadcastCommandHandler', () => {
  let mqttClient: IMqttClientService;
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
  let messageHandler: (topic: string, payload: Buffer) => void;

  /** The Lane collaborators the handler's competition services use, built from the mocks of each test. */
  interface LaneControls {
    safetyStopControl: Pick<ILaneSafetyStopControl, 'isStopped' | 'getState'>;
    timedTargetControl: ITimedTargetControl;
  }

  function createHandler(overrides: Partial<LaneControls> = {}): BroadcastCommandHandler {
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
      progression: new DirectorProgression({ commandBus, timerService, competitionRepository, safetyStopControl }),
      shootOff: new DirectorShootOff({
        competitionRepository,
        shootOffControl,
        timedTargetControl,
        safetyStopControl,
        laneIdentity,
      }),
      timedTarget: new DirectorTimedTarget({ competitionRepository, timedTargetControl, safetyStopControl }),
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

    (mqttClient.onMessage as ReturnType<typeof vi.fn>).mockImplementation(
      (h: (topic: string, payload: Buffer) => void) => {
        messageHandler = h;
        return () => {
          /* unsubscribe */
        };
      },
    );

    (commandBus.execute as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function sendMessage(action: string, payload: Record<string, unknown>): Promise<void> {
    await handler.subscribeToCompetition(COMPETITION_ID);
    const topic = `saika/competition/${COMPETITION_ID}/command/${action}`;
    messageHandler(topic, Buffer.from(JSON.stringify(payload)));
    await flushPromises();
  }

  function lastAcknowledgement(): { status: string; error?: { code: string; message: string } } {
    const acknowledgements = vi
      .mocked(mqttClient.publish)
      .mock.calls.filter(([topic]) => topic.includes('/acknowledgement/'));
    return JSON.parse(acknowledgements.at(-1)![1] as string);
  }

  /** The command executed, and Director told that it did nothing. */
  function expectDoneWithoutEffect() {
    expect(commandBus.execute).not.toHaveBeenCalled();
    expect(timerService.startAt).not.toHaveBeenCalled();
    expect(timerService.expire).not.toHaveBeenCalled();
    expect(lastAcknowledgement()).toMatchObject({ status: 'done' });
  }

  function expectInvalidTransition(detail: string) {
    expect(lastAcknowledgement()).toMatchObject({
      status: 'error',
      error: { code: 'INVALID_PHASE_TRANSITION', message: `INVALID_PHASE_TRANSITION: ${detail}` },
    });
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

  describe('start-sighting', () => {
    beforeEach(() => {
      competitionState = createCompetitionState('IDLE', 0, 0);
    });

    it('executes StartPreparation + timer startAt', async () => {
      const now = new Date().toISOString();
      const cmd = buildCommand({
        timerStartAt: now,
        timerDurationSeconds: 900,
      });

      await sendMessage('start-sighting', cmd);

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, now, 900);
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

    it('does not reset a Lane that already started sighting when a new commandId is retried', async () => {
      competitionState = createCompetitionState('ACTIVE', 0, 0);
      const cmd = buildCommand({
        commandId: 'd4444444-4444-4444-a444-444444444444',
        timerStartAt: new Date().toISOString(),
        timerDurationSeconds: 900,
      });

      await sendMessage('start-sighting', cmd);

      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(timerService.startAt).toHaveBeenCalledOnce();
    });

    it.each([
      ['SERIES_COMPLETE', 0, 0],
      ['ACTIVE', 1, 0],
    ] as const)('leaves a Lane in %s at %i:%i untouched', async (phase, stageIndex, seriesIndex) => {
      competitionState = createCompetitionState(phase, stageIndex, seriesIndex);

      await sendMessage(
        'start-sighting',
        buildCommand({ timerStartAt: new Date().toISOString(), timerDurationSeconds: 900 }),
      );

      expectDoneWithoutEffect();
    });

    it('does not start the sighting timer when safety STOP activates during StartStage', async () => {
      const latch = safetyLatch();
      handler = createHandler({ safetyStopControl: latch.control });
      vi.mocked(commandBus.execute).mockImplementation(async () => latch.raise());

      await sendMessage(
        'start-sighting',
        buildCommand({ timerStartAt: new Date().toISOString(), timerDurationSeconds: 900 }),
      );

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(timerService.startAt).not.toHaveBeenCalled();
      expectExecutionFailure('Safety stop stop-1 is active; timer-started is blocked');
    });
  });

  describe('end-sighting', () => {
    it('executes EndPreparation', async () => {
      await sendMessage('end-sighting', buildCommand());

      expect(commandBus.execute).toHaveBeenCalled();
    });

    it('rejects end-sighting before the sighting stage started', async () => {
      competitionState = createCompetitionState('IDLE', 0, 0);

      await sendMessage('end-sighting', buildCommand());

      expect(commandBus.execute).not.toHaveBeenCalled();
      expectInvalidTransition(
        'end-sighting requires an active or completed sighting stage; current state is IDLE at 0:0',
      );
    });

    it.each([
      ['SERIES_COMPLETE', 0, 0],
      ['ACTIVE', 1, 0],
    ] as const)('treats a Lane in %s at %i:%i as past the sighting stage', async (phase, stageIndex, seriesIndex) => {
      competitionState = createCompetitionState(phase, stageIndex, seriesIndex);

      await sendMessage('end-sighting', buildCommand());

      expectDoneWithoutEffect();
    });
  });

  describe('shoot-off', () => {
    beforeEach(() => {
      competitionState = CompetitionState.reconstruct({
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
      });
    });

    it('opens and closes one targeted tie-break window', async () => {
      const timerStartAt = new Date().toISOString();
      await sendMessage(
        'start-shoot-off',
        buildCommand({
          runId: RUN_ID,
          iteration: 1,
          timerStartAt,
          timerDurationSeconds: 50,
          shotsPerLane: 1,
          targetLaneIds: [LANE_ID, OTHER_LANE_ID],
        }),
      );

      expect(shootOffControl.open).toHaveBeenCalledWith({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 1,
        timerStartAt,
        timerDurationSeconds: 50,
        shotsPerLane: 1,
      });

      await sendMessage(
        'stop-shoot-off',
        buildCommand({
          commandId: 'a7777777-7777-4777-a777-777777777777',
          runId: RUN_ID,
          iteration: 1,
          targetLaneIds: [LANE_ID, OTHER_LANE_ID],
        }),
      );

      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, RUN_ID, 1);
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

    it('does not open a window when safety STOP activates during the competition lookup', async () => {
      let stopped = false;
      competitionRepository = {
        findById: vi.fn(async () => {
          stopped = true;
          return competitionState;
        }),
      };
      const safetyStopControl = {
        isStopped: vi.fn(() => stopped),
        getState: vi.fn(() => ({ safetyStopId: 'a7777777-7777-4777-a777-777777777777' })),
      } as unknown as Pick<ILaneSafetyStopControl, 'isStopped' | 'getState'>;
      handler = createHandler({ safetyStopControl });

      await sendMessage(
        'start-shoot-off',
        buildCommand({
          runId: RUN_ID,
          iteration: 1,
          timerStartAt: new Date().toISOString(),
          timerDurationSeconds: 50,
          shotsPerLane: 1,
          targetLaneIds: [LANE_ID, OTHER_LANE_ID],
        }),
      );

      expect(shootOffControl.open).not.toHaveBeenCalled();
      const acknowledgements = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => call[0].includes('/acknowledgement/'));
      expect(JSON.parse(acknowledgements.at(-1)![1])).toMatchObject({
        status: 'error',
        error: { message: expect.stringContaining('Safety stop') },
      });
    });

    it.each([
      { round: 'a Qualification', config: BR60S.config, phase: 'SERIES_COMPLETE' },
      { round: 'a running Final series', config: { ...BR60S.config, name: 'Final' }, phase: 'ACTIVE' },
    ] as const)('rejects a shoot-off in $round', async ({ config, phase }) => {
      competitionState = createCompetitionState(phase, 0, 0, config);

      await sendMessage(
        'start-shoot-off',
        buildCommand({
          runId: RUN_ID,
          iteration: 1,
          timerStartAt: new Date().toISOString(),
          timerDurationSeconds: 50,
          shotsPerLane: 1,
          targetLaneIds: [LANE_ID, OTHER_LANE_ID],
        }),
      );

      expect(shootOffControl.open).not.toHaveBeenCalled();
      expectInvalidTransition(`start-shoot-off requires a completed Final series; current state is ${phase} at 0:0`);
    });
  });

  describe('start-match', () => {
    beforeEach(() => {
      competitionState = createCompetitionState('SERIES_COMPLETE', 0, 0);
    });

    it('executes StartMatch + timer startAt', async () => {
      const now = new Date().toISOString();
      const cmd = buildCommand({
        timerStartAt: now,
        timerDurationSeconds: 3600,
      });

      await sendMessage('start-match', cmd);

      expect(commandBus.execute).toHaveBeenCalledTimes(2);
      expect(vi.mocked(commandBus.execute).mock.calls.map(([token]) => token.name)).toEqual([
        'AdvanceStage',
        'StartNextSeries',
      ]);
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, now, 3600);
    });

    it('resumes only StartNextSeries when AdvanceStage already succeeded', async () => {
      competitionState = createCompetitionState('STAGE_ENTERED', 1, 0);
      const now = new Date().toISOString();

      await sendMessage(
        'start-match',
        buildCommand({
          commandId: 'e5555555-5555-4555-a555-555555555555',
          timerStartAt: now,
          timerDurationSeconds: 3600,
        }),
      );

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(vi.mocked(commandBus.execute).mock.calls[0]?.[0].name).toBe('StartNextSeries');
    });

    it('rejects a conventional MATCH start without its generic timer duration', async () => {
      await sendMessage('start-match', buildCommand({ timerStartAt: new Date().toISOString() }));

      expect(commandBus.execute).not.toHaveBeenCalled();
      const acknowledgements = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter(([topic]) => topic.includes('/acknowledgement/'));
      expect(JSON.parse(acknowledgements.at(-1)?.[1] as string)).toMatchObject({
        status: 'error',
        error: { message: 'A conventional match requires timerDurationSeconds' },
      });
    });

    it('resumes StartNextSeries from SERIES_ENTERED at the first match series', async () => {
      competitionState = createCompetitionState('SERIES_ENTERED', 1, 0);
      const now = new Date().toISOString();

      await sendMessage('start-match', buildCommand({ timerStartAt: now, timerDurationSeconds: 3600 }));

      expect(vi.mocked(commandBus.execute).mock.calls.map(([token]) => token.name)).toEqual(['StartNextSeries']);
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, now, 3600);
    });

    it('restarts only the match timer of a Lane already firing the first match series', async () => {
      competitionState = createCompetitionState('ACTIVE', 1, 0);
      const now = new Date().toISOString();

      await sendMessage('start-match', buildCommand({ timerStartAt: now, timerDurationSeconds: 3600 }));

      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, now, 3600);
    });

    it.each([
      ['ACTIVE', 1, 1],
      ['SERIES_COMPLETE', 1, 0],
    ] as const)('leaves a Lane in %s at %i:%i untouched', async (phase, stageIndex, seriesIndex) => {
      competitionState = createCompetitionState(phase, stageIndex, seriesIndex);

      await sendMessage(
        'start-match',
        buildCommand({ timerStartAt: new Date().toISOString(), timerDurationSeconds: 3600 }),
      );

      expectDoneWithoutEffect();
    });

    it('rejects a match start before the sighting stage completed', async () => {
      competitionState = createCompetitionState('ACTIVE', 0, 0);

      await sendMessage(
        'start-match',
        buildCommand({ timerStartAt: new Date().toISOString(), timerDurationSeconds: 3600 }),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
      expectInvalidTransition('start-match requires a completed sighting stage; current state is ACTIVE at 0:0');
    });

    it('rejects a match start in a round without a scored stage', async () => {
      competitionState = createCompetitionState('SERIES_COMPLETE', 0, 0, {
        ...BR60S.config,
        stages: BR60S.config.stages.map((stage) => ({ ...stage, scored: false })),
      });

      await sendMessage(
        'start-match',
        buildCommand({ timerStartAt: new Date().toISOString(), timerDurationSeconds: 3600 }),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
      expectInvalidTransition(
        'start-match requires a configured scored stage; current state is SERIES_COMPLETE at 0:0',
      );
    });
  });

  describe('timed-target commands', () => {
    let timedTargetControl: ITimedTargetControl;

    beforeEach(() => {
      competitionState = CompetitionState.create(COMPETITION_ID, 'd4444444-4444-4444-a444-444444444444', P25.config)
        .startStage()
        .expireTimer()
        .advanceToNextStage()
        .startNextSeries();
      timedTargetControl = {
        enforcementMode: 'REQUIRED',
        start: vi.fn().mockReturnValue({}),
        cancel: vi.fn().mockReturnValue({}),
        getState: vi.fn().mockReturnValue(null),
        tryAcceptShot: vi.fn(),
        recordUnload: vi.fn().mockReturnValue({}),
        restore: vi.fn(),
        dispose: vi.fn(),
      } as unknown as ITimedTargetControl;
      handler = createHandler({ timedTargetControl });
    });

    it('arms the RulePack program at the Director supplied absolute LOAD time', async () => {
      const loadAt = new Date().toISOString();

      await sendMessage(
        'start-timed-target',
        buildCommand({
          programId: 'P25_MATCH_PRECISION_240',
          purpose: 'MATCH',
          stageIndex: 1,
          seriesIndex: 0,
          loadAt,
          targetLaneIds: [LANE_ID],
        }),
      );

      expect(timedTargetControl.start).toHaveBeenCalledWith({
        sequenceId: COMMAND_ID,
        competitionId: COMPETITION_ID,
        program: expect.objectContaining({ id: 'P25_MATCH_PRECISION_240', purpose: 'MATCH' }),
        stageIndex: 1,
        seriesIndex: 0,
        targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
        loadAt: new Date(loadAt),
      });
    });

    it('arms one simultaneous RulePack sequence and an independent five-shot shoot-off window', async () => {
      competitionState = CompetitionState.reconstruct({
        id: COMPETITION_ID,
        sessionId: 'd4444444-4444-4444-a444-444444444444',
        config: P25_FINAL.config,
        phase: 'SERIES_COMPLETE',
        currentStageIndex: 1,
        currentSeriesIndex: 0,
        seriesShotCount: 5,
        timer: Timer.create(0),
        startedAt: Date.now(),
        finishedAt: null,
      });
      vi.mocked(timedTargetControl.start).mockReturnValue({
        sequenceId: COMMAND_ID,
      } as ReturnType<ITimedTargetControl['start']>);
      const loadAt = new Date(Date.now() + 5_000).toISOString();

      await sendMessage(
        'start-shoot-off',
        buildCommand({
          runId: RUN_ID,
          iteration: 1,
          timerStartAt: loadAt,
          shotsPerLane: 5,
          targetLaneIds: [LANE_ID, OTHER_LANE_ID],
          timedTarget: {
            programId: 'P25_FINAL_SHOOT_OFF_RAPID_3_7',
            participantExecution: 'SIMULTANEOUS',
          },
        }),
      );

      expect(timedTargetControl.start).toHaveBeenCalledWith(
        expect.objectContaining({
          sequenceId: COMMAND_ID,
          program: expect.objectContaining({
            id: 'P25_FINAL_SHOOT_OFF_RAPID_3_7',
            purpose: 'SHOOT_OFF',
          }),
          stageIndex: 1,
          seriesIndex: 0,
          targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026',
          loadAt: new Date(loadAt),
        }),
      );
      expect(shootOffControl.open).toHaveBeenCalledWith({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 1,
        timerStartAt: loadAt,
        timerDurationSeconds: 71,
        shotsPerLane: 5,
        timedTargetProgramId: 'P25_FINAL_SHOOT_OFF_RAPID_3_7',
      });
    });

    it('offsets a sequential RFPM shoot-off Lane by the ordered participant slot', async () => {
      competitionState = CompetitionState.reconstruct({
        id: COMPETITION_ID,
        sessionId: 'd4444444-4444-4444-a444-444444444444',
        config: RFPM_FINAL.config,
        phase: 'SERIES_COMPLETE',
        currentStageIndex: 1,
        currentSeriesIndex: 5,
        seriesShotCount: 5,
        timer: Timer.create(0),
        startedAt: Date.now(),
        finishedAt: null,
      });
      vi.mocked(timedTargetControl.start).mockReturnValue({
        sequenceId: COMMAND_ID,
      } as ReturnType<ITimedTargetControl['start']>);
      const firstLoadAt = new Date(Date.now() + 5_000);

      await sendMessage(
        'start-shoot-off',
        buildCommand({
          runId: RUN_ID,
          iteration: 1,
          timerStartAt: firstLoadAt.toISOString(),
          shotsPerLane: 5,
          targetLaneIds: [OTHER_LANE_ID, LANE_ID],
          timedTarget: {
            programId: 'RFPM_FINAL_SHOOT_OFF_4',
            participantExecution: 'SEQUENTIAL',
          },
        }),
      );

      const expectedLoadAt = new Date(firstLoadAt.getTime() + 41_300);
      expect(timedTargetControl.start).toHaveBeenCalledWith(expect.objectContaining({ loadAt: expectedLoadAt }));
      expect(shootOffControl.open).toHaveBeenCalledWith(
        expect.objectContaining({ timerStartAt: expectedLoadAt.toISOString(), timerDurationSeconds: 32 }),
      );
    });

    it('cancels an unfinished shoot-off target sequence when STOP closes acquisition', async () => {
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        purpose: 'SHOOT_OFF',
        phase: 'FIRING',
      } as ReturnType<ITimedTargetControl['getState']>);

      await sendMessage(
        'stop-shoot-off',
        buildCommand({
          runId: RUN_ID,
          iteration: 1,
          targetLaneIds: [LANE_ID, OTHER_LANE_ID],
        }),
      );

      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, RUN_ID, 1);
      expect(timedTargetControl.cancel).toHaveBeenCalledWith({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        reason: 'Shoot-off firing was closed by the Director',
      });
    });

    it('enters a timed-target MATCH without starting the generic timer', async () => {
      competitionState = CompetitionState.create(COMPETITION_ID, 'd4444444-4444-4444-a444-444444444444', P25.config)
        .startStage()
        .expireTimer();

      await sendMessage('start-match', buildCommand({ timerStartAt: new Date().toISOString() }));

      expect(vi.mocked(commandBus.execute).mock.calls.map(([token]) => token.name)).toEqual([
        'AdvanceStage',
        'StartNextSeries',
      ]);
      expect(timerService.startAt).not.toHaveBeenCalled();
    });

    it('does not arm a sequence when safety STOP activates during the competition lookup', async () => {
      let stopped = false;
      competitionRepository = {
        findById: vi.fn(async () => {
          stopped = true;
          return competitionState;
        }),
      };
      const safetyStopControl = {
        isStopped: vi.fn(() => stopped),
        getState: vi.fn(() => ({ safetyStopId: 'a7777777-7777-4777-a777-777777777777' })),
      } as unknown as Pick<ILaneSafetyStopControl, 'isStopped' | 'getState'>;
      handler = createHandler({ safetyStopControl, timedTargetControl });

      await sendMessage(
        'start-timed-target',
        buildCommand({
          programId: 'P25_MATCH_PRECISION_240',
          purpose: 'MATCH',
          stageIndex: 1,
          seriesIndex: 0,
          loadAt: new Date().toISOString(),
          targetLaneIds: [LANE_ID],
        }),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
      const acknowledgements = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter(([topic]) => topic.includes('/acknowledgement/'));
      expect(JSON.parse(acknowledgements.at(-1)?.[1] as string)).toMatchObject({
        status: 'error',
        error: { message: expect.stringContaining('Safety stop') },
      });
    });

    it('cancels only the current sequence', async () => {
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        phase: 'FIRING',
      } as ReturnType<ITimedTargetControl['getState']>);

      await sendMessage(
        'cancel-timed-target',
        buildCommand({
          sequenceId: '07777777-7777-4777-a777-777777777777',
          reason: 'Range interruption',
          targetLaneIds: [LANE_ID],
        }),
      );

      expect(timedTargetControl.cancel).toHaveBeenCalledWith({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        reason: 'Range interruption',
      });
    });

    it('acknowledges a cancel of a finished sequence without cancelling it again', async () => {
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        phase: 'COMPLETE',
      } as ReturnType<ITimedTargetControl['getState']>);

      await sendMessage(
        'cancel-timed-target',
        buildCommand({ sequenceId: '07777777-7777-4777-a777-777777777777', reason: 'Range interruption' }),
      );

      expect(timedTargetControl.cancel).not.toHaveBeenCalled();
      expect(lastAcknowledgement()).toMatchObject({ status: 'done' });
    });

    it('rejects a cancel of a sequence that is not current', async () => {
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: '18888888-8888-4888-a888-888888888888',
        phase: 'FIRING',
      } as ReturnType<ITimedTargetControl['getState']>);

      await sendMessage(
        'cancel-timed-target',
        buildCommand({ sequenceId: '07777777-7777-4777-a777-777777777777', reason: 'Range interruption' }),
      );

      expect(timedTargetControl.cancel).not.toHaveBeenCalled();
      expectExecutionFailure('Timed target sequence 07777777-7777-4777-a777-777777777777 is not current');
    });

    it('records an UNLOAD of the current sequence', async () => {
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        phase: 'AFTER_TIME',
      } as ReturnType<ITimedTargetControl['getState']>);
      const observedAt = new Date().toISOString();

      await sendMessage(
        'record-timed-target-unload',
        buildCommand({
          sequenceId: '07777777-7777-4777-a777-777777777777',
          observedAt,
          officialName: 'Range Officer',
          targetLaneIds: [LANE_ID],
        }),
      );

      expect(timedTargetControl.getState).toHaveBeenCalledWith(COMPETITION_ID);
      expect(timedTargetControl.recordUnload).toHaveBeenCalledWith({
        observationId: COMMAND_ID,
        sequenceId: '07777777-7777-4777-a777-777777777777',
        occurredAt: new Date(observedAt),
        officialName: 'Range Officer',
      });
      expect(lastAcknowledgement()).toMatchObject({ status: 'done' });
    });

    it.each([
      { current: 'no sequence', state: null },
      {
        current: 'another sequence',
        state: { sequenceId: '18888888-8888-4888-a888-888888888888', phase: 'AFTER_TIME' },
      },
    ])('rejects an UNLOAD while $current is current', async ({ state }) => {
      vi.mocked(timedTargetControl.getState).mockReturnValue(state as ReturnType<ITimedTargetControl['getState']>);

      await sendMessage(
        'record-timed-target-unload',
        buildCommand({
          sequenceId: '07777777-7777-4777-a777-777777777777',
          observedAt: new Date().toISOString(),
          officialName: 'Range Officer',
          targetLaneIds: [LANE_ID],
        }),
      );

      expect(timedTargetControl.recordUnload).not.toHaveBeenCalled();
      expectExecutionFailure('UNLOAD sequence is not current');
    });

    it('rejects a generic MATCH timer for a timed-target match', async () => {
      competitionState = CompetitionState.create(COMPETITION_ID, 'd4444444-4444-4444-a444-444444444444', P25.config)
        .startStage()
        .expireTimer();

      await sendMessage(
        'start-match',
        buildCommand({ timerStartAt: new Date().toISOString(), timerDurationSeconds: 600 }),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
      expectExecutionFailure('A timed-target match must not use a generic MATCH timer');
    });

    it('arms the sighting program of the stage', async () => {
      const loadAt = new Date().toISOString();

      await sendMessage(
        'start-timed-target',
        buildCommand({
          programId: 'P25_SIGHTING_PRECISION_240',
          purpose: 'SIGHTING',
          stageIndex: 1,
          seriesIndex: 0,
          loadAt,
        }),
      );

      expect(timedTargetControl.start).toHaveBeenCalledWith({
        sequenceId: COMMAND_ID,
        competitionId: COMPETITION_ID,
        program: expect.objectContaining({ id: 'P25_SIGHTING_PRECISION_240', purpose: 'SIGHTING' }),
        stageIndex: 1,
        seriesIndex: 0,
        targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
        loadAt: new Date(loadAt),
      });
    });

    it.each([
      { phase: 'ACTIVE', seriesIndex: 1 },
      { phase: 'SERIES_COMPLETE', seriesIndex: 0 },
    ] as const)('rejects a timed target for 1:$seriesIndex while the Lane is $phase at 1:0', async (row) => {
      competitionState = createCompetitionState(row.phase, 1, 0, P25.config);

      await sendMessage(
        'start-timed-target',
        buildCommand({
          programId: 'P25_MATCH_PRECISION_240',
          purpose: 'MATCH',
          stageIndex: 1,
          seriesIndex: row.seriesIndex,
          loadAt: new Date().toISOString(),
        }),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
      expectInvalidTransition(
        `start-timed-target requires active series 1:${row.seriesIndex}; current state is ${row.phase} at 1:0`,
      );
    });

    it.each([
      { purpose: 'MATCH', programId: 'P25_MATCH_RAPID_3_7' },
      { purpose: 'SIGHTING', programId: 'P25_MATCH_PRECISION_240' },
    ])('rejects $programId, which is not the $purpose program at the series', async ({ purpose, programId }) => {
      await sendMessage(
        'start-timed-target',
        buildCommand({ programId, purpose, stageIndex: 1, seriesIndex: 0, loadAt: new Date().toISOString() }),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
      expectExecutionFailure(`Timed target program ${programId} is not configured for ${purpose} at 1:0`);
    });

    it.each([
      {
        round: 'does not define',
        programId: 'P25_MATCH_PRECISION_240',
        config: {
          ...P25.config,
          timedTarget: {
            ...P25.config.timedTarget!,
            programs: P25.config.timedTarget!.programs.filter((program) => program.id !== 'P25_MATCH_PRECISION_240'),
          },
        },
      },
      {
        round: 'defines for another purpose',
        programId: 'P25_SIGHTING_PRECISION_240',
        config: {
          ...P25.config,
          stages: P25.config.stages.map((stage) => ({
            ...stage,
            series: stage.series.map((series) => ({ ...series, timedTargetProgramId: 'P25_SIGHTING_PRECISION_240' })),
          })),
        },
      },
    ])('rejects a configured MATCH program the round $round', async ({ programId, config }) => {
      competitionState = createCompetitionState('ACTIVE', 1, 0, config);

      await sendMessage(
        'start-timed-target',
        buildCommand({ programId, purpose: 'MATCH', stageIndex: 1, seriesIndex: 0, loadAt: new Date().toISOString() }),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
      expectExecutionFailure(`Timed target program ${programId} is unavailable`);
    });

    it('rejects a timed target without a target scoring profile', async () => {
      competitionState = createCompetitionState('ACTIVE', 1, 0, withoutTargetProfiles(P25.config));

      await sendMessage(
        'start-timed-target',
        buildCommand({
          programId: 'P25_MATCH_PRECISION_240',
          purpose: 'MATCH',
          stageIndex: 1,
          seriesIndex: 0,
          loadAt: new Date().toISOString(),
        }),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
      expectExecutionFailure('Timed target stage has no target scoring profile');
    });

    describe('timed shoot-off', () => {
      const SHOOT_OFF_PROGRAM_ID = 'P25_FINAL_SHOOT_OFF_RAPID_3_7';

      beforeEach(() => {
        competitionState = createCompetitionState('SERIES_COMPLETE', 1, 0, P25_FINAL.config);
        vi.mocked(timedTargetControl.start).mockReturnValue({
          sequenceId: COMMAND_ID,
        } as ReturnType<ITimedTargetControl['start']>);
      });

      function sendTimedShootOff(overrides: Record<string, unknown> = {}) {
        return sendMessage(
          'start-shoot-off',
          buildCommand({
            runId: RUN_ID,
            iteration: 1,
            timerStartAt: new Date(Date.now() + 5_000).toISOString(),
            shotsPerLane: 5,
            targetLaneIds: [LANE_ID, OTHER_LANE_ID],
            timedTarget: { programId: SHOOT_OFF_PROGRAM_ID, participantExecution: 'SIMULTANEOUS' },
            ...overrides,
          }),
        );
      }

      it.each(['P25_FINAL_MATCH_RAPID_3_7', 'P25_FINAL_UNKNOWN'])(
        'rejects program %s, which the round has not for shoot-offs',
        async (programId) => {
          await sendTimedShootOff({ timedTarget: { programId, participantExecution: 'SIMULTANEOUS' } });

          expect(timedTargetControl.start).not.toHaveBeenCalled();
          expect(shootOffControl.open).not.toHaveBeenCalled();
          expectExecutionFailure(`Shoot-off timed target program ${programId} is unavailable`);
        },
      );

      it('rejects a shoot-off whose shots per Lane differ from the program', async () => {
        await sendTimedShootOff({ shotsPerLane: 4 });

        expect(timedTargetControl.start).not.toHaveBeenCalled();
        expectExecutionFailure(`Shoot-off timed target program ${SHOOT_OFF_PROGRAM_ID} requires 5 shots`);
      });

      it('rejects a timed shoot-off without a target scoring profile', async () => {
        competitionState = createCompetitionState('SERIES_COMPLETE', 1, 0, withoutTargetProfiles(P25_FINAL.config));

        await sendTimedShootOff();

        expect(timedTargetControl.start).not.toHaveBeenCalled();
        expectExecutionFailure('Timed target Final stage has no target scoring profile');
      });

      it('does not arm the sequence when safety STOP activates during the competition lookup', async () => {
        const latch = safetyLatch();
        competitionRepository = {
          findById: vi.fn(async () => {
            latch.raise();
            return competitionState;
          }),
        };
        handler = createHandler({ safetyStopControl: latch.control, timedTargetControl });

        await sendTimedShootOff();

        expect(timedTargetControl.start).not.toHaveBeenCalled();
        expect(shootOffControl.open).not.toHaveBeenCalled();
        expectExecutionFailure('Safety stop stop-1 is active; start-shoot-off is blocked');
      });

      it('cancels the armed sequence when safety STOP activates before the window opens', async () => {
        const latch = safetyLatch();
        vi.mocked(timedTargetControl.start).mockImplementation(() => {
          latch.raise();
          return { sequenceId: COMMAND_ID } as ReturnType<ITimedTargetControl['start']>;
        });
        handler = createHandler({ safetyStopControl: latch.control, timedTargetControl });

        await sendTimedShootOff();

        expect(shootOffControl.open).not.toHaveBeenCalled();
        expect(timedTargetControl.cancel).toHaveBeenCalledWith({
          sequenceId: COMMAND_ID,
          reason: 'Shoot-off acquisition window could not be opened',
        });
        expectExecutionFailure('Safety stop stop-1 is active; start-shoot-off is blocked');
      });

      it('cancels the armed sequence when the window does not open', async () => {
        vi.mocked(shootOffControl.open).mockReturnValueOnce({
          status: 'CLOSED',
        } as unknown as ReturnType<ICompetitionShootOffControl['open']>);

        await sendTimedShootOff();

        expect(timedTargetControl.cancel).toHaveBeenCalledWith({
          sequenceId: COMMAND_ID,
          reason: 'Shoot-off acquisition window could not be opened',
        });
        expectExecutionFailure('Unexpected shoot-off window state: CLOSED');
      });
    });

    it.each([
      { purpose: 'MATCH', phase: 'FIRING' },
      { purpose: 'SHOOT_OFF', phase: 'COMPLETE' },
    ])('leaves a $purpose sequence in $phase alone when STOP closes the shoot-off', async ({ purpose, phase }) => {
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        purpose,
        phase,
      } as ReturnType<ITimedTargetControl['getState']>);

      await sendMessage(
        'stop-shoot-off',
        buildCommand({ runId: RUN_ID, iteration: 1, targetLaneIds: [LANE_ID, OTHER_LANE_ID] }),
      );

      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, RUN_ID, 1);
      expect(timedTargetControl.cancel).not.toHaveBeenCalled();
      expect(lastAcknowledgement()).toMatchObject({ status: 'done' });
    });
  });

  describe('advance-series', () => {
    beforeEach(() => {
      competitionState = createCompetitionState('SERIES_COMPLETE', 1, 0);
    });

    it('advances and starts the next series', async () => {
      const cmd = buildCommand({ stageIndex: 1, fromSeriesIndex: 0 });

      await sendMessage('advance-series', cmd);

      expect(commandBus.execute).toHaveBeenCalledTimes(2);
      expect(vi.mocked(commandBus.execute).mock.calls.map(([token]) => token.name)).toEqual([
        'AdvanceStage',
        'StartNextSeries',
      ]);
    });

    it('does not advance again when a retried Lane is already at the destination series', async () => {
      competitionState = createCompetitionState('ACTIVE', 1, 1);

      await sendMessage(
        'advance-series',
        buildCommand({
          commandId: 'f6666666-6666-4666-a666-666666666666',
          stageIndex: 1,
          fromSeriesIndex: 0,
        }),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
      const acknowledgements = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter(([topic]) => topic.includes('/acknowledgement/'));
      expect(JSON.parse(acknowledgements.at(-1)?.[1] as string)).toMatchObject({ status: 'done' });
    });

    it('resumes only StartNextSeries when the first half of an advance already succeeded', async () => {
      competitionState = createCompetitionState('SERIES_ENTERED', 1, 1);

      await sendMessage(
        'advance-series',
        buildCommand({
          commandId: '07777777-7777-4777-a777-777777777777',
          stageIndex: 1,
          fromSeriesIndex: 0,
        }),
      );

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(vi.mocked(commandBus.execute).mock.calls[0]?.[0].name).toBe('StartNextSeries');
    });

    it('resumes StartNextSeries when every Lane reports the persisted destination', async () => {
      competitionState = createCompetitionState('SERIES_ENTERED', 1, 5);

      await sendMessage(
        'advance-series',
        buildCommand({
          commandId: '18888888-8888-4888-a888-888888888888',
          stageIndex: 1,
          fromSeriesIndex: 5,
          resumeOnly: true,
        }),
      );

      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(vi.mocked(commandBus.execute).mock.calls[0]?.[0].name).toBe('StartNextSeries');
    });

    it('does not advance a Lane that already started a resume-only destination', async () => {
      competitionState = createCompetitionState('ACTIVE', 1, 2);

      await sendMessage(
        'advance-series',
        buildCommand({
          commandId: '29999999-9999-4999-a999-999999999999',
          stageIndex: 1,
          fromSeriesIndex: 2,
          resumeOnly: true,
        }),
      );

      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it('acknowledges an advance of a finished competition without effect', async () => {
      competitionState = createCompetitionState('FINISHED', 1, 5);

      await sendMessage('advance-series', buildCommand({ stageIndex: 1, fromSeriesIndex: 5 }));

      expectDoneWithoutEffect();
    });

    it.each([
      { from: 9, phase: 'SERIES_COMPLETE', at: 0, expected: 'existing series 1:9' },
      { from: 2, phase: 'SERIES_COMPLETE', at: 0, expected: 'series 1:2' },
      { from: 0, phase: 'ACTIVE', at: 0, expected: 'completed series 1:0' },
      { from: 5, phase: 'SERIES_COMPLETE', at: 5, expected: 'a series after 1:5' },
    ] as const)('rejects an advance from 1:$from while the Lane is $phase at 1:$at', async (row) => {
      competitionState = createCompetitionState(row.phase, 1, row.at);

      await sendMessage('advance-series', buildCommand({ stageIndex: 1, fromSeriesIndex: row.from }));

      expect(commandBus.execute).not.toHaveBeenCalled();
      expectInvalidTransition(`advance-series requires ${row.expected}; current state is ${row.phase} at 1:${row.at}`);
    });

    it.each([
      { phase: 'SERIES_COMPLETE', at: 0, from: 0 },
      { phase: 'ACTIVE', at: 2, from: 1 },
    ] as const)('ignores a resume-only advance from 1:$from while the Lane is $phase at 1:$at', async (row) => {
      competitionState = createCompetitionState(row.phase, 1, row.at);

      await sendMessage('advance-series', buildCommand({ stageIndex: 1, fromSeriesIndex: row.from, resumeOnly: true }));

      expectDoneWithoutEffect();
    });

    it('leaves a Lane beyond the destination untouched', async () => {
      competitionState = createCompetitionState('SERIES_ENTERED', 1, 2);

      await sendMessage('advance-series', buildCommand({ stageIndex: 1, fromSeriesIndex: 0 }));

      expectDoneWithoutEffect();
    });

    it('starts the timer of the next series after StartNextSeries', async () => {
      const timerStartAt = new Date().toISOString();

      await sendMessage(
        'advance-series',
        buildCommand({ stageIndex: 1, fromSeriesIndex: 0, timerStartAt, timerDurationSeconds: 300 }),
      );

      expect(vi.mocked(commandBus.execute).mock.calls.map(([token]) => token.name)).toEqual([
        'AdvanceStage',
        'StartNextSeries',
      ]);
      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, timerStartAt, 300);
      expect(vi.mocked(timerService.startAt).mock.invocationCallOrder[0]).toBeGreaterThan(
        vi.mocked(commandBus.execute).mock.invocationCallOrder[1]!,
      );
    });

    it('does not start the next series when safety STOP activates during AdvanceStage', async () => {
      const latch = safetyLatch();
      handler = createHandler({ safetyStopControl: latch.control });
      vi.mocked(commandBus.execute).mockImplementation(async () => latch.raise());

      await sendMessage('advance-series', buildCommand({ stageIndex: 1, fromSeriesIndex: 0 }));

      expect(vi.mocked(commandBus.execute).mock.calls.map(([token]) => token.name)).toEqual(['AdvanceStage']);
      expectExecutionFailure('Safety stop stop-1 is active; advance-series is blocked');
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

      messageHandler(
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

  describe('timer-started', () => {
    function timerStarted() {
      return buildCommand({
        timerScope: 'STAGE',
        timerStartAt: new Date().toISOString(),
        timerDurationSeconds: 600,
        stageIndex: 0,
        seriesIndex: null,
      });
    }

    it('calls timerService.startAt', async () => {
      const now = new Date().toISOString();
      const cmd = buildCommand({
        timerScope: 'STAGE',
        timerStartAt: now,
        timerDurationSeconds: 600,
        stageIndex: 0,
        seriesIndex: null,
      });

      await sendMessage('timer-started', cmd);

      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, now, 600);
    });

    it('ignores a timer start of a finished competition', async () => {
      competitionState = createCompetitionState('FINISHED', 1, 5);

      await sendMessage('timer-started', timerStarted());

      expectDoneWithoutEffect();
    });

    it('does not start the timer when safety STOP activates during the competition lookup', async () => {
      const latch = safetyLatch();
      competitionRepository = {
        findById: vi.fn(async () => {
          latch.raise();
          return competitionState;
        }),
      };
      handler = createHandler({ safetyStopControl: latch.control });

      await sendMessage('timer-started', timerStarted());

      expect(timerService.startAt).not.toHaveBeenCalled();
      expectExecutionFailure('Safety stop stop-1 is active; timer-started is blocked');
    });
  });

  describe('timer-expired', () => {
    it('expires the local competition timer', async () => {
      const cmd = buildCommand({
        timerScope: 'STAGE',
        stageIndex: 0,
        seriesIndex: null,
        expiredAt: new Date().toISOString(),
      });

      await sendMessage('timer-expired', cmd);

      expect(timerService.expire).toHaveBeenCalledWith(COMPETITION_ID);
    });

    it('ignores a timer expiry of a finished competition', async () => {
      competitionState = createCompetitionState('FINISHED', 1, 5);

      await sendMessage(
        'timer-expired',
        buildCommand({ timerScope: 'STAGE', stageIndex: 1, seriesIndex: null, expiredAt: new Date().toISOString() }),
      );

      expectDoneWithoutEffect();
    });
  });

  describe('resumed stage clock in a waiting phase', () => {
    it.each(['SIGHTING', 'RUNNING_MATCH'] as const)(
      'accepts same-stage advance-series after %s resume',
      async (status) => {
        competitionState = createCompetitionState('SERIES_COMPLETE', 1, 0);
        vi.mocked(interruptionControl.get).mockReturnValue({ interruptionId: OTHER_LANE_ID, status } as ReturnType<
          ICompetitionInterruptionControl['get']
        >);
        await sendMessage('advance-series', buildCommand({ stageIndex: 1, fromSeriesIndex: 0 }));
        const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
        expect(ack.status).toBe('done');
        expect(commandBus.execute).toHaveBeenCalled();
      },
    );
    it('retries the missing start of the final entered series after an official resume', async () => {
      competitionState = createCompetitionState('SERIES_ENTERED', 1, 5);
      vi.mocked(interruptionControl.get).mockReturnValue({
        interruptionId: OTHER_LANE_ID,
        status: 'RUNNING_MATCH',
      } as ReturnType<ICompetitionInterruptionControl['get']>);
      await sendMessage('advance-series', buildCommand({ stageIndex: 1, fromSeriesIndex: 4 }));
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack.status).toBe('done');
      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(vi.mocked(commandBus.execute).mock.calls[0]![0].name).toBe('StartNextSeries');
    });

    it('accepts resumeOnly at an already-entered same-stage destination', async () => {
      competitionState = createCompetitionState('SERIES_ENTERED', 1, 1);
      vi.mocked(interruptionControl.get).mockReturnValue({
        interruptionId: OTHER_LANE_ID,
        status: 'RUNNING_MATCH',
      } as ReturnType<ICompetitionInterruptionControl['get']>);
      await sendMessage('advance-series', buildCommand({ stageIndex: 1, fromSeriesIndex: 1, resumeOnly: true }));
      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(vi.mocked(commandBus.execute).mock.calls[0]![0].name).toBe('StartNextSeries');
    });

    it.each([
      {
        reason: 'while the stage clock is still paused',
        status: 'PAUSED',
        at: 0,
        fields: { stageIndex: 1, fromSeriesIndex: 0 },
      },
      {
        reason: 'that brings its own timer',
        status: 'RUNNING_MATCH',
        at: 0,
        fields: {
          stageIndex: 1,
          fromSeriesIndex: 0,
          timerStartAt: '2026-02-24T10:00:00.000Z',
          timerDurationSeconds: 300,
        },
      },
      { reason: 'of another stage', status: 'RUNNING_MATCH', at: 0, fields: { stageIndex: 0, fromSeriesIndex: 0 } },
      {
        reason: 'past the last completed series',
        status: 'RUNNING_MATCH',
        at: 5,
        fields: { stageIndex: 1, fromSeriesIndex: 5 },
      },
    ] as const)('keeps blocking an advance-series $reason', async ({ status, at, fields }) => {
      competitionState = createCompetitionState('SERIES_COMPLETE', 1, at);
      vi.mocked(interruptionControl.get).mockReturnValue({ interruptionId: OTHER_LANE_ID, status } as ReturnType<
        ICompetitionInterruptionControl['get']
      >);

      await sendMessage('advance-series', buildCommand(fields));

      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(lastAcknowledgement()).toMatchObject({ status: 'error', error: { code: 'MQTT_LANE_INTERRUPTED' } });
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

    messageHandler(`saika/competition/${COMPETITION_ID}/command/start-sighting`, Buffer.from(JSON.stringify(command)));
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
      messageHandler(`saika/competition/${COMPETITION_ID}/command/${action}`, Buffer.from(JSON.stringify(command)));
      await vi.advanceTimersByTimeAsync(1_000);
    }

    function expectNothingStarted() {
      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(timerService.startAt).not.toHaveBeenCalled();
      expect(shootOffControl.open).not.toHaveBeenCalled();
    }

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

    it('does not run a pending start of the previous competition after joining again', async () => {
      await receiveWaitingStart('start-sighting');

      await handler.subscribeToCompetition(COMPETITION_ID);
      await vi.advanceTimersByTimeAsync(5_000);

      expectNothingStarted();
      expectCancelledAcknowledgements();
    });

    it.each(actions)('does not run a pending %s when safety STOP activates during the wait', async (action) => {
      const latch = safetyLatch();
      handler = createHandler({ safetyStopControl: latch.control });
      await receiveWaitingStart(action);

      latch.raise();
      await vi.advanceTimersByTimeAsync(2_000);

      expectNothingStarted();
      expectExecutionFailure(`Safety stop stop-1 is active; ${action} is blocked`);
    });

    it('opens a pending shoot-off window although an interruption arrived during the wait', async () => {
      // Suspected bug B6 (owner question): start-shoot-off reads the competition, and the receive boundary the
      // interruption, only before the wait; start-sighting and start-match read the competition after theirs.
      await receiveWaitingStart('start-shoot-off');

      vi.mocked(interruptionControl.get).mockReturnValue({
        interruptionId: OTHER_LANE_ID,
        status: 'PAUSED',
      } as ReturnType<ICompetitionInterruptionControl['get']>);
      await vi.advanceTimersByTimeAsync(2_000);

      expect(competitionRepository.findById).toHaveBeenCalledOnce();
      expect(shootOffControl.open).toHaveBeenCalledOnce();
      expect(lastAcknowledgement()).toMatchObject({ status: 'done' });
    });
  });

  describe('idempotency', () => {
    it('skips duplicate commandId', async () => {
      const cmd = buildCommand();

      await handler.subscribeToCompetition(COMPETITION_ID);
      const topic = `saika/competition/${COMPETITION_ID}/command/end-sighting`;

      messageHandler(topic, Buffer.from(JSON.stringify(cmd)));
      await flushPromises();
      expect(commandBus.execute).toHaveBeenCalledTimes(1);

      messageHandler(topic, Buffer.from(JSON.stringify(cmd)));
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
      messageHandler(topic, Buffer.from(JSON.stringify(cmd)));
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
      messageHandler(topic, Buffer.from(JSON.stringify(cmd)));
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
      messageHandler(topic, Buffer.from(JSON.stringify(cmd)));
      await fakeFlush();

      expect(timerService.startAt).toHaveBeenCalledWith(COMPETITION_ID, '2026-02-24T10:00:00.000Z', 900);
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
      messageHandler(topic, Buffer.from(JSON.stringify(cmd)));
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
      messageHandler(topic, Buffer.from(JSON.stringify(cmd)));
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
