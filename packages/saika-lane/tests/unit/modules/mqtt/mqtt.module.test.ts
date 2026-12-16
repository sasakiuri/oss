// SPDX-License-Identifier: MIT
import mqtt from 'mqtt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { CompetitionTypeRegistry } from '@/main/modules/competition/domain/CompetitionTypeRegistry';
import { BR60S, ALL_COMPETITION_TYPES } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import { type ICompetitionShootOffControl } from '@/main/modules/competition-shoot-off';
import { SqliteCompetitionShootOffShotOutbox } from '@/main/modules/competition-shoot-off/infra/SqliteCompetitionShootOffShotOutbox';
import { EstComplaintSignalService, LaneEstComplaintContextSource } from '@/main/modules/est-complaint-signal';
import { SqliteEstComplaintSignalRepository } from '@/main/modules/est-complaint-signal/infra/SqliteEstComplaintSignalRepository';
import { DirectorMembership, LaneAssignments } from '@/main/modules/lane-assignment';
import { StoredLaneAssignment } from '@/main/modules/lane-assignment/infra/StoredLaneAssignment';
import type { IMalfunctionFiringContextSource } from '@/main/modules/malfunction-firing';
import { MalfunctionFiringService } from '@/main/modules/malfunction-firing/application/MalfunctionFiringService';
import { SqliteMalfunctionFiringRepository } from '@/main/modules/malfunction-firing/infra/SqliteMalfunctionFiringRepository';
import { mqttModule } from '@/main/modules/mqtt/mqtt.module';
import {
  LaneQualificationMalfunctionContextSource,
  QualificationMalfunctionSignalService,
} from '@/main/modules/qualification-malfunction-signal';
import { SqliteQualificationMalfunctionSignalRepository } from '@/main/modules/qualification-malfunction-signal/infra/SqliteQualificationMalfunctionSignalRepository';
import {
  type IQualificationRecoveryAdjudicationControl,
  type IQualificationRecoveryControl,
  type IQualificationRecoverySettlementControl,
} from '@/main/modules/qualification-recovery';
import { SqliteQualificationRecoveryShotOutbox } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryShotOutbox';
import { RangeOfficerRequestService } from '@/main/modules/range-officer-request';
import { SqliteRangeOfficerRequestRepository } from '@/main/modules/range-officer-request/infra/SqliteRangeOfficerRequestRepository';
import { ReserveLaneTransferService } from '@/main/modules/reserve-lane-transfer/application/ReserveLaneTransferService';
import { SqliteReserveLaneTransferJournal } from '@/main/modules/reserve-lane-transfer/infra/SqliteReserveLaneTransferJournal';
import { StoredReserveLaneTransferState } from '@/main/modules/reserve-lane-transfer/infra/StoredReserveLaneTransferState';
import { LaneSafetyStopState, type ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Shot } from '@/main/modules/session/domain/Shot';
import type { IAppSettingsStore } from '@/main/modules/settings/application/IAppSettingsStore';
import { SqliteShotObservationEvidenceOutbox } from '@/main/modules/shot-observation/infra/SqliteShotObservationEvidenceOutbox';
import { type ITimedTargetControl } from '@/main/modules/timed-target';
import { SqliteTimedTargetSequenceRepository } from '@/main/modules/timed-target/infra/SqliteTimedTargetSequenceRepository';
import { TimingProfileService } from '@/main/modules/timing-profiles';
import { StoredTimingProfiles } from '@/main/modules/timing-profiles/infra/StoredTimingProfiles';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';
import type { ILocalStorage } from '@/shared/storage/ILocalStorage';

import { buildSession } from '../../../helpers/factories';
import {
  createMockSettingsStore,
  createMockStartup,
  createMockStorage,
  createMockTimerService,
} from '../../../helpers/mockDependencies';

const { mockMqttClient } = vi.hoisted(() => ({
  mockMqttClient: {
    connected: false,
    on: vi.fn(),
    removeListener: vi.fn(),
    removeAllListeners: vi.fn(),
    end: vi.fn(),
    publishAsync: vi.fn(),
    subscribeAsync: vi.fn(),
    unsubscribeAsync: vi.fn(),
  },
}));

// ── mock electron ──────────────────────────────────────────────
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0-test' },
}));

// ── mock mqtt ──────────────────────────────────────────────────
vi.mock('mqtt', () => ({
  default: {
    connect: vi.fn(() => mockMqttClient),
  },
}));

// ── mock logger ────────────────────────────────────────────────
const { logger } = vi.hoisted(() => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => logger,
}));

function createMockEventBus(): IEventBus {
  return {
    emit: vi.fn(),
    on: vi.fn(() => () => {}),
  } as unknown as IEventBus;
}

function createMockIpcRouter(): IpcRouter {
  return {
    register: vi.fn(),
  } as unknown as IpcRouter;
}

function createMockCommandBus(): CommandBus {
  return {
    execute: vi.fn(),
    register: vi.fn(),
    use: vi.fn(),
  } as unknown as CommandBus;
}

function createMockQueryBus(): QueryBus {
  return {
    execute: vi.fn(),
    register: vi.fn(),
    use: vi.fn(),
  } as unknown as QueryBus;
}

function createMockCompetitionRepository(): ICompetitionRepository {
  return {
    save: vi.fn(),
    findById: vi.fn(),
    findBySessionId: vi.fn(),
    findActive: vi.fn().mockResolvedValue(null),
    delete: vi.fn(),
  };
}

function createMockSessionRepository(): ISessionRepository {
  return {
    save: vi.fn(),
    saveShot: vi.fn(),
    saveReset: vi.fn(),
    readResetEpoch: vi.fn().mockResolvedValue(null),
    findById: vi.fn().mockResolvedValue(null),
    findAll: vi.fn().mockResolvedValue([]),
    delete: vi.fn(),
    findActive: vi.fn().mockResolvedValue(null),
  };
}

function createMockInterruptionControl(): ICompetitionInterruptionControl {
  return {
    pause: vi.fn(),
    resume: vi.fn(),
    resumeMatch: vi.fn(),
    get: vi.fn().mockReturnValue(null),
    clear: vi.fn(),
  };
}

function createMockSafetyStopControl(): ILaneSafetyStopControl {
  return {
    activate: vi.fn(),
    clear: vi.fn(),
    getState: vi.fn().mockReturnValue(null),
    isStopped: vi.fn().mockReturnValue(false),
  };
}

describe('mqtt.module', () => {
  let eventBus: IEventBus;
  let ipcRouter: IpcRouter;
  let storage: ILocalStorage;
  let settingsStore: IAppSettingsStore;
  let commandBus: CommandBus;
  let queryBus: QueryBus;
  let competitionRepository: ICompetitionRepository;
  let timerService: ICompetitionTimer;
  let competitionInterruptionControl: ICompetitionInterruptionControl;
  let competitionShootOffControl: ICompetitionShootOffControl;
  let qualificationRecoveryControl: IQualificationRecoveryControl;
  let qualificationRecoveryAdjudicationControl: IQualificationRecoveryAdjudicationControl;
  let qualificationRecoverySettlementControl: IQualificationRecoverySettlementControl;
  let safetyStopControl: ILaneSafetyStopControl;
  let timedTargetControl: ITimedTargetControl;
  let sessionRepository: ISessionRepository;
  let database: ReturnType<typeof createSqliteDb>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockMqttClient.connected = false;
    mockMqttClient.end.mockImplementation((_force: boolean, _options: object, callback: (error?: Error) => void) => {
      mockMqttClient.connected = false;
      callback();
    });
    mockMqttClient.publishAsync.mockResolvedValue(undefined);
    mockMqttClient.subscribeAsync.mockResolvedValue(undefined);
    mockMqttClient.unsubscribeAsync.mockResolvedValue(undefined);
    eventBus = createMockEventBus();
    ipcRouter = createMockIpcRouter();
    storage = createMockStorage({ 'mqtt.laneId': '11111111-1111-4111-8111-111111111111' });
    settingsStore = createMockSettingsStore();
    commandBus = createMockCommandBus();
    queryBus = createMockQueryBus();
    competitionRepository = createMockCompetitionRepository();
    timerService = createMockTimerService();
    competitionInterruptionControl = createMockInterruptionControl();
    competitionShootOffControl = {
      open: vi.fn(),
      close: vi.fn(),
      getState: vi.fn().mockReturnValue(null),
      canAcceptShot: vi.fn().mockReturnValue(false),
      recordShot: vi.fn(),
    } as unknown as ICompetitionShootOffControl;
    qualificationRecoveryControl = {
      start: vi.fn(),
      cancel: vi.fn(),
      get: vi.fn().mockReturnValue(null),
      getLatest: vi.fn().mockReturnValue(null),
      restoreActive: vi.fn().mockReturnValue(null),
    };
    qualificationRecoveryAdjudicationControl = {
      apply: vi.fn(),
      get: vi.fn().mockReturnValue(null),
    };
    qualificationRecoverySettlementControl = {
      apply: vi.fn(),
      get: vi.fn().mockReturnValue(null),
    };
    safetyStopControl = createMockSafetyStopControl();
    timedTargetControl = {
      enforcementMode: 'REQUIRED',
      start: vi.fn(),
      cancel: vi.fn(),
      getState: vi.fn().mockReturnValue(null),
      tryAcceptShot: vi.fn(),
      restore: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ITimedTargetControl;
    sessionRepository = createMockSessionRepository();
    database = createSqliteDb(':memory:');
  });

  afterEach(() => database.close());

  function moduleDeps(startup = createMockStartup()) {
    const timedTargetSequenceRepository = new SqliteTimedTargetSequenceRepository(database);
    const laneAssignments = new LaneAssignments(new StoredLaneAssignment(storage), async () => null);
    const malfunctionFiringContext: IMalfunctionFiringContextSource = { prepare: vi.fn() };
    return {
      eventBus,
      ipcRouter,
      storage,
      settingsStore,
      queryBus,
      startup,
      membership: new DirectorMembership(storage, eventBus),
      laneAssignments,
      commandBus,
      competitionRepository,
      competitionTypes: new CompetitionTypeRegistry(ALL_COMPETITION_TYPES),
      timerService,
      competitionInterruptionControl,
      competitionShootOffControl,
      qualificationRecoveryControl,
      qualificationRecoveryAdjudicationControl,
      qualificationRecoverySettlementControl,
      safetyStopControl,
      reserveTransferControl: new ReserveLaneTransferService(
        new SqliteReserveLaneTransferJournal(database),
        new StoredReserveLaneTransferState(
          competitionRepository,
          sessionRepository,
          {
            read: (competitionId) => laneAssignments.current(competitionId),
            restore: (competitionId, json) => laneAssignments.restore(competitionId, json),
          },
          safetyStopControl,
          competitionInterruptionControl,
          eventBus,
        ),
        () => settingsStore.getLaneId(),
      ),
      rangeOfficerRequestService: new RangeOfficerRequestService(new SqliteRangeOfficerRequestRepository(database)),
      qualificationMalfunctionSignalService: new QualificationMalfunctionSignalService(
        new SqliteQualificationMalfunctionSignalRepository(database),
      ),
      qualificationMalfunctionContextSource: new LaneQualificationMalfunctionContextSource(
        competitionRepository,
        sessionRepository,
        laneAssignments,
        timedTargetControl,
      ),
      estComplaintSignalService: new EstComplaintSignalService(new SqliteEstComplaintSignalRepository(database)),
      estComplaintContextSource: new LaneEstComplaintContextSource(
        competitionRepository,
        sessionRepository,
        laneAssignments,
        timedTargetControl,
      ),
      malfunctionFiringControl: new MalfunctionFiringService(
        new SqliteMalfunctionFiringRepository(database),
        malfunctionFiringContext,
        timedTargetControl,
        eventBus,
        undefined,
        (runId) =>
          timedTargetSequenceRepository.findBySequenceId(runId)?.acceptedShots.map((shot) => shot.observationId) ?? [],
      ),
      timedTargetControl,
      qualificationRecoveryShotOutbox: new SqliteQualificationRecoveryShotOutbox(database),
      competitionShootOffShotOutbox: new SqliteCompetitionShootOffShotOutbox(database),
      shotObservationEvidenceOutbox: new SqliteShotObservationEvidenceOutbox(database),
      timingProfileService: new TimingProfileService(new StoredTimingProfiles(storage), {
        connection: () => null,
        hasActiveCompetition: async () => false,
      }),
      sessionRepository,
    };
  }

  it('should have correct name', () => {
    expect(mqttModule.name).toBe('mqtt');
  });

  it('should declare correct dependencies', () => {
    expect(mqttModule.deps).toEqual([
      'membership',
      'laneAssignments',
      'startup',
      'eventBus',
      'ipcRouter',
      'storage',
      'settingsStore',
      'queryBus',
      'commandBus',
      'competitionRepository',
      'competitionTypes',
      'timerService',
      'competitionInterruptionControl',
      'competitionShootOffControl',
      'qualificationRecoveryControl',
      'qualificationRecoveryAdjudicationControl',
      'qualificationRecoverySettlementControl',
      'safetyStopControl',
      'reserveTransferControl',
      'malfunctionFiringControl',
      'rangeOfficerRequestService',
      'qualificationMalfunctionSignalService',
      'qualificationMalfunctionContextSource',
      'estComplaintSignalService',
      'estComplaintContextSource',
      'timedTargetControl',
      'qualificationRecoveryShotOutbox',
      'competitionShootOffShotOutbox',
      'shotObservationEvidenceOutbox',
      'timingProfileService',
      'sessionRepository',
    ]);
  });

  it('queries persisted membership before MQTT connects', async () => {
    vi.mocked(storage.get).mockImplementation((key) => (key === 'mqtt.competitionId' ? 'competition-1' : undefined));
    mqttModule.register(moduleDeps(createMockStartup()));
    const handlers = vi.mocked(ipcRouter.register).mock.calls[0]![1] as unknown as {
      getDirectorMembership(): Promise<{ competitionId: string | null; revision: number }>;
    };
    await expect(handlers.getDirectorMembership()).resolves.toEqual({ competitionId: 'competition-1', revision: 0 });
    expect(mockMqttClient.subscribeAsync).not.toHaveBeenCalled();
  });

  it('serves the recorded safety state, or an unrecorded STOP request over it', async () => {
    const recorded = LaneSafetyStopState.create({
      safetyStopId: 'stop-1',
      status: 'STOPPED',
      reason: 'Recorded stop',
      stoppedBy: 'CRO',
      stoppedAt: new Date('2026-09-01T01:00:00.000Z'),
    });
    const requested = LaneSafetyStopState.create({
      safetyStopId: 'stop-2',
      status: 'STOPPED',
      reason: 'Requested stop',
      stoppedBy: 'Director',
      stoppedAt: new Date('2026-09-01T02:00:00.000Z'),
    });
    vi.mocked(safetyStopControl.getState).mockReturnValue(recorded);
    mqttModule.register(moduleDeps(createMockStartup()));
    const handlers = vi.mocked(ipcRouter.register).mock.calls[0]![1] as unknown as {
      getSafetyState(): Promise<unknown>;
    };
    const fields = {
      timerSnapshot: null,
      clearedBy: null,
      clearanceReason: null,
      clearedAt: null,
    };
    await expect(handlers.getSafetyState()).resolves.toEqual({
      status: 'STOPPED',
      safetyStopId: 'stop-1',
      reason: 'Recorded stop',
      stoppedBy: 'CRO',
      stoppedAt: '2026-09-01T01:00:00.000Z',
      ...fields,
    });
    (safetyStopControl as { unrecordedStop?: LaneSafetyStopState }).unrecordedStop = requested;
    await expect(handlers.getSafetyState()).resolves.toEqual({
      status: 'STOP_REQUEST_UNRECORDED',
      safetyStopId: 'stop-2',
      reason: 'Requested stop',
      stoppedBy: 'Director',
      stoppedAt: '2026-09-01T02:00:00.000Z',
      ...fields,
    });
  });

  it('should register without errors', () => {
    expect(() => {
      mqttModule.register(moduleDeps(createMockStartup()));
    }).not.toThrow();
  });

  it('should register IPC handlers via ipcRouter', () => {
    mqttModule.register(moduleDeps(createMockStartup()));

    expect(ipcRouter.register).toHaveBeenCalledTimes(1);
    expect(ipcRouter.register).toHaveBeenCalledWith(expect.objectContaining({ namespace: 'mqtt' }), expect.any(Object));
  });

  it('should subscribe to ConnectionEstablished and ConnectionLost events', () => {
    mqttModule.register(moduleDeps(createMockStartup()));

    expect(eventBus.on).toHaveBeenCalledWith('ConnectionEstablished', expect.any(Function));
    expect(eventBus.on).toHaveBeenCalledWith('ConnectionLost', expect.any(Function));
  });

  it('should subscribe to ShotRecorded event', () => {
    mqttModule.register(moduleDeps(createMockStartup()));

    expect(eventBus.on).toHaveBeenCalledWith('ShotRecorded', expect.any(Function));
  });

  it.each([
    [false, true],
    [true, false],
    [true, true],
  ])(
    'auto-connects after READY only when enabled=%s and autoConnect=%s, sharing a button connect',
    async (enabled, autoConnect) => {
      const startup = createMockStartup();
      settingsStore.saveMqttSettings({
        ...settingsStore.getMqttSettings(),
        enabled: enabled!,
        autoConnect: autoConnect!,
        brokerUrl: 'mqtt://localhost:1883',
      });
      mockMqttClient.on.mockReset();
      mqttModule.register(moduleDeps(startup));
      expect(mockMqttClient.on).not.toHaveBeenCalled();
      const afterReady = vi.mocked(startup.afterReady).mock.calls[0]![0];
      const automatic = afterReady();
      expect(mockMqttClient.on.mock.calls.some(([event]) => event === 'connect')).toBe(enabled && autoConnect);
      if (!enabled || !autoConnect) {
        await automatic;
        return;
      }
      const handlers = vi.mocked(ipcRouter.register).mock.calls[0]![1] as unknown as {
        connectMqtt(input: { brokerUrl: string; autoConnect?: boolean }): Promise<void>;
        disconnectMqtt(): Promise<void>;
      };
      const manual = handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883', autoConnect: true });
      const connected = mockMqttClient.on.mock.calls.find(([event]) => event === 'connect')![1];
      expect(mockMqttClient.on.mock.calls.filter(([event]) => event === 'connect')).toHaveLength(1);
      mockMqttClient.connected = true;
      connected();
      await Promise.all([automatic, manual]);
      expect(mockMqttClient.subscribeAsync).toHaveBeenCalledTimes(1);
      await handlers.disconnectMqtt();
    },
  );

  function registerConnection(startup = createMockStartup()) {
    mqttModule.register(moduleDeps(startup));
    return vi.mocked(ipcRouter.register).mock.calls[0]![1] as unknown as {
      connectMqtt(input: { brokerUrl: string; laneAlias?: string; autoConnect?: boolean }): Promise<void>;
      disconnectMqtt(): Promise<void>;
      getMqttStatus(): Promise<{ status: string; error?: string }>;
    };
  }

  function recordTimeline(): string[] {
    const timeline: string[] = [];
    mockMqttClient.publishAsync.mockImplementation(
      async (topic: string, payload: string, options: { retain: boolean }) => {
        const status = topic.endsWith('/hardware/state') ? ` ${JSON.parse(payload).connection.status}` : '';
        timeline.push(`publish ${topic}${status}${options.retain ? ' retained' : ''}`);
      },
    );
    mockMqttClient.subscribeAsync.mockImplementation(async (topic: string) => {
      timeline.push(`subscribe ${topic}`);
    });
    mockMqttClient.unsubscribeAsync.mockImplementation(async (topic: string) => {
      timeline.push(`unsubscribe ${topic}`);
    });
    vi.mocked(eventBus.emit).mockImplementation((event: { type: string; error?: string }) => {
      timeline.push(`event ${event.type}${event.error ? ' with error' : ''}`);
    });
    mockMqttClient.on.mockImplementation((event: string, callback: () => void) => {
      if (event === 'connect')
        setTimeout(() => {
          mockMqttClient.connected = true;
          timeline.push('connected');
          callback();
        }, 0);
    });
    return timeline;
  }

  const STORAGE_LANE_ID = '11111111-1111-4111-8111-111111111111';
  const SETTINGS_LANE_ID = '550e8400-e29b-41d4-a716-446655440000';
  const COMPETITION_ID = '22222222-2222-4222-8222-222222222222';
  const laneRetainedStates = [
    `publish saika/lane/${STORAGE_LANE_ID}/hardware/state disconnected retained`,
    `publish saika/lane/${STORAGE_LANE_ID}/safety/state retained`,
    `publish saika/lane/${STORAGE_LANE_ID}/range-officer/request retained`,
    `publish saika/lane/${STORAGE_LANE_ID}/qualification-malfunction/signal retained`,
    `publish saika/lane/${STORAGE_LANE_ID}/est-complaint/signal retained`,
  ];
  const competitionRetainedStates = [
    `publish saika/competition/${COMPETITION_ID}/lane/${STORAGE_LANE_ID}/state retained`,
    `publish saika/competition/${COMPETITION_ID}/lane/${STORAGE_LANE_ID}/score retained`,
    // The second competition state marks the end of the shot replay.
    `publish saika/competition/${COMPETITION_ID}/lane/${STORAGE_LANE_ID}/state retained`,
  ];

  function joinActiveCompetition(): void {
    const session = buildSession();
    const state = CompetitionState.create(COMPETITION_ID, session.id, BR60S.config);
    vi.mocked(competitionRepository.findActive).mockResolvedValue(state);
    vi.mocked(competitionRepository.findById).mockResolvedValue(state);
    vi.mocked(sessionRepository.findById).mockResolvedValue(session);
  }

  it('publishes retained Lane state on connect and republishes it before announcing the connection', async () => {
    joinActiveCompetition();
    const timeline = recordTimeline();
    const handlers = registerConnection();
    await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });
    // The connect sequence publishes the Lane-owned states once and the retained republish publishes them again.
    expect(timeline).toEqual([
      'connected',
      ...laneRetainedStates,
      `subscribe saika/lane/${SETTINGS_LANE_ID}/command/+`,
      ...laneRetainedStates,
      ...competitionRetainedStates,
      'event MqttConnected',
    ]);
    timeline.length = 0;
    await handlers.disconnectMqtt();
    // A graceful disconnect does not trigger the broker Will, so the offline state is published first.
    expect(timeline).toEqual([
      `publish saika/lane/${STORAGE_LANE_ID}/hardware/state offline retained`,
      `unsubscribe saika/lane/${SETTINGS_LANE_ID}/command/+`,
      'event MqttDisconnected',
    ]);
  });

  it('replays recorded shots on connect without the shots a shoot-off captured', async () => {
    const shootOffShotOutbox = new SqliteCompetitionShootOffShotOutbox(database);
    const sessionId = '33333333-3333-4333-8333-333333333333';
    const recorded = (timestamp: string) =>
      Shot.create({
        impactPoint: new ImpactPoint(1, -1),
        score: new Score(101),
        mode: Mode.sighting(),
        timestamp: new Date(timestamp),
        shotNumber: 1,
        seriesNumber: 1,
        innerTen: false,
        competitionContext: { competitionId: COMPETITION_ID, stageIndex: 0, seriesIndex: 0 },
      });
    const sighting = recorded('2026-09-03T01:00:00.000Z');
    const tieBreak = recorded('2026-09-03T01:05:00.000Z');
    shootOffShotOutbox.enqueue({
      schemaVersion: 1,
      competitionId: COMPETITION_ID,
      runId: '44444444-4444-4444-8444-444444444444',
      iteration: 1,
      laneId: STORAGE_LANE_ID,
      shotId: tieBreak.id,
      x: 1,
      y: -1,
      effectiveScoreX10: 101,
      deviceScoreX10: null,
      calculatedScoreX10: 101,
      innerTen: false,
      firedAt: tieBreak.timestamp.toISOString(),
      receivedAt: tieBreak.timestamp.toISOString(),
      publishedAt: tieBreak.timestamp.toISOString(),
    });
    const state = CompetitionState.create(COMPETITION_ID, sessionId, BR60S.config);
    vi.mocked(competitionRepository.findActive).mockResolvedValue(state);
    vi.mocked(competitionRepository.findById).mockResolvedValue(state);
    vi.mocked(sessionRepository.findById).mockResolvedValue({
      id: sessionId,
      allShots: [sighting, tieBreak],
    } as never);
    recordTimeline();
    mqttModule.register({ ...moduleDeps(), competitionShootOffShotOutbox: shootOffShotOutbox });
    const handlers = vi.mocked(ipcRouter.register).mock.calls[0]![1] as unknown as {
      connectMqtt(input: { brokerUrl: string }): Promise<void>;
      disconnectMqtt(): Promise<void>;
    };
    await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });

    const replayed = mockMqttClient.publishAsync.mock.calls
      .filter(([topic]) => topic === `saika/competition/${COMPETITION_ID}/lane/${STORAGE_LANE_ID}/shot`)
      .map(([, payload]) => JSON.parse(payload as string).shotId);
    expect(replayed).toEqual([sighting.id]);
    await handlers.disconnectMqtt();
  });

  it('republishes retained Lane state when startup becomes READY on an open connection', async () => {
    joinActiveCompetition();
    const startup = createMockStartup();
    const ready = vi.spyOn(startup, 'isReady').mockReturnValue(false);
    const timeline = recordTimeline();
    const handlers = registerConnection(startup);
    await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });
    timeline.length = 0;
    ready.mockReturnValue(true);
    await vi.mocked(startup.afterReady).mock.calls[0]![0]();
    expect(timeline).toEqual([...laneRetainedStates, ...competitionRetainedStates, 'event MqttConnected']);
    await handlers.disconnectMqtt();
  });

  it('keeps a Range Officer request locally and warns when its retained publication fails', async () => {
    mockMqttClient.on.mockImplementation((event: string, callback: () => void) => {
      if (event === 'connect')
        setTimeout(() => {
          mockMqttClient.connected = true;
          callback();
        }, 0);
    });
    const handlers = registerConnection() as unknown as {
      connectMqtt(input: { brokerUrl: string }): Promise<void>;
      disconnectMqtt(): Promise<void>;
      requestRangeOfficer(input: {
        category: 'SAFETY';
        message?: string;
      }): Promise<{ requestId: string; status: string }>;
      clearRangeOfficerRequest(input: { requestId: string }): Promise<{ requestId: string; status: string }>;
    };
    await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });
    mockMqttClient.publishAsync.mockImplementation(async (topic: string) => {
      if (topic.endsWith('/range-officer/request')) throw new Error('broker rejected');
    });
    logger.warn.mockClear();

    const requested = await handlers.requestRangeOfficer({ category: 'SAFETY', message: 'Check lane' });
    expect(requested).toMatchObject({ status: 'ACTIVE', laneId: SETTINGS_LANE_ID });
    const cleared = await handlers.clearRangeOfficerRequest({ requestId: requested.requestId });
    expect(cleared).toMatchObject({ status: 'CLEARED', requestId: requested.requestId });

    expect(logger.warn.mock.calls).toEqual([
      [
        '[MQTT Module] Range Officer request retained locally for retry',
        'mqtt',
        { error: `Failed to publish message to topic: saika/lane/${STORAGE_LANE_ID}/range-officer/request` },
      ],
      [
        '[MQTT Module] Cleared Range Officer request retained locally for retry',
        'mqtt',
        { error: `Failed to publish message to topic: saika/lane/${STORAGE_LANE_ID}/range-officer/request` },
      ],
    ]);
    mockMqttClient.publishAsync.mockResolvedValue(undefined);
    await handlers.disconnectMqtt();
  });

  it('queues different manual settings behind an in-flight automatic connection', async () => {
    const startup = createMockStartup();
    settingsStore.saveMqttSettings({
      ...settingsStore.getMqttSettings(),
      enabled: true,
      autoConnect: true,
      brokerUrl: 'mqtt://auto:1883',
      laneAlias: 'Auto Lane',
    });
    const save = vi.spyOn(settingsStore, 'saveMqttSettings');
    mockMqttClient.on.mockReset();
    const handlers = registerConnection(startup);
    const automatic = vi.mocked(startup.afterReady).mock.calls[0]![0]();
    const manual = handlers.connectMqtt({
      brokerUrl: 'mqtt://manual:1883',
      laneAlias: 'Manual Lane',
      autoConnect: true,
    });
    expect(mockMqttClient.on.mock.calls.filter(([event]) => event === 'connect')).toHaveLength(1);
    mockMqttClient.connected = true;
    mockMqttClient.on.mock.calls.find(([event]) => event === 'connect')![1]();
    await automatic;
    await vi.waitFor(() =>
      expect(mockMqttClient.on.mock.calls.filter(([event]) => event === 'connect')).toHaveLength(3),
    );
    mockMqttClient.connected = true;
    mockMqttClient.on.mock.calls
      .filter(([event]) => event === 'connect')
      .at(-1)![1]();
    await manual;
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ brokerUrl: 'mqtt://manual:1883', laneAlias: 'Manual Lane' }),
    );
    await handlers.disconnectMqtt();
  });

  it('publishes only hardware and safety states while startup is ERROR', async () => {
    const startup = createMockStartup();
    vi.spyOn(startup, 'isReady').mockReturnValue(false);
    vi.mocked(competitionRepository.findActive).mockRejectedValue(new Error('Unreadable run'));
    mockMqttClient.on.mockImplementation((event: string, callback: () => void) => {
      if (event === 'connect')
        setTimeout(() => {
          mockMqttClient.connected = true;
          callback();
        }, 0);
    });
    const handlers = registerConnection(startup);
    await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });
    const topics = mockMqttClient.publishAsync.mock.calls.map(([topic]) => topic as string);
    expect(topics.length).toBeGreaterThan(0);
    expect(topics.every((topic) => topic.includes('/hardware/state') || topic.includes('/safety/state'))).toBe(true);
    expect(competitionRepository.findActive).not.toHaveBeenCalled();
    await handlers.disconnectMqtt();
  });

  it('keeps a failed first republish visible and lets a manual connect retry it', async () => {
    const session = buildSession();
    const state = CompetitionState.create('11111111-1111-4111-8111-111111111111', session.id, BR60S.config);
    vi.mocked(competitionRepository.findActive).mockResolvedValue(state);
    vi.mocked(competitionRepository.findById).mockResolvedValue(state);
    vi.mocked(sessionRepository.findById).mockResolvedValue(session);
    let fail = true;
    mockMqttClient.publishAsync.mockImplementation(async (topic: string) => {
      if (fail && topic.endsWith('/score')) throw new Error('Initial score replay failed');
    });
    mockMqttClient.on.mockImplementation((event: string, callback: () => void) => {
      if (event === 'connect')
        setTimeout(() => {
          mockMqttClient.connected = true;
          callback();
        }, 0);
    });
    const handlers = registerConnection();
    await expect(handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' })).rejects.toMatchObject({
      code: 'MQTT_PUBLISH_FAILED',
    });
    expect(await handlers.getMqttStatus()).toMatchObject({
      status: 'disconnected',
      error: expect.stringContaining('/score'),
    });
    fail = false;
    await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });
    expect(await handlers.getMqttStatus()).toMatchObject({ status: 'connected' });
    expect((await handlers.getMqttStatus()).error).toBeUndefined();
    await handlers.disconnectMqtt();
  });

  it('reconciles resume state on ERROR to READY with an existing MQTT connection', async () => {
    eventBus = new TypedEventBus();
    const startup = createMockStartup();
    const ready = vi.spyOn(startup, 'isReady').mockReturnValue(false);
    const restore = vi.spyOn(MalfunctionFiringService.prototype, 'restore');
    mockMqttClient.on.mockReset().mockImplementation((event: string, callback: () => void) => {
      if (event === 'connect')
        setTimeout(() => {
          mockMqttClient.connected = true;
          callback();
        }, 0);
    });
    const handlers = registerConnection(startup);
    try {
      await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });
      expect(restore).not.toHaveBeenCalled();
      const connections = vi.mocked(mqtt.connect).mock.calls.length;
      ready.mockReturnValue(true);
      await vi.mocked(startup.afterReady).mock.calls[0]![0]();
      expect(restore).toHaveBeenCalledOnce();
      expect(mqtt.connect).toHaveBeenCalledTimes(connections);
      expect(await handlers.getMqttStatus()).toMatchObject({ status: 'connected' });
    } finally {
      restore.mockRestore();
      await handlers.disconnectMqtt();
    }
  });

  it('should publish offline and close the client when initial subscription fails', async () => {
    let emittedInitialConnect = false;
    mockMqttClient.on.mockImplementation((event: string, handler: Function) => {
      if (event === 'connect' && !emittedInitialConnect) {
        emittedInitialConnect = true;
        setTimeout(() => {
          mockMqttClient.connected = true;
          handler();
        }, 0);
      }
    });
    mockMqttClient.subscribeAsync.mockRejectedValueOnce(new Error('subscription rejected'));

    mqttModule.register(moduleDeps(createMockStartup()));
    const handlers = vi.mocked(ipcRouter.register).mock.calls[0]?.[1] as unknown as {
      connectMqtt(input: { brokerUrl: string; laneAlias?: string; autoConnect?: boolean }): Promise<void>;
      getMqttStatus(): Promise<{ status: string }>;
    };

    await expect(
      handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883', laneAlias: 'Lane 4' }),
    ).rejects.toMatchObject({ code: 'MQTT_SUBSCRIBE_FAILED' });

    expect(mockMqttClient.publishAsync).toHaveBeenCalledWith(
      'saika/lane/11111111-1111-4111-8111-111111111111/hardware/state',
      expect.stringContaining('"status":"offline"'),
      { qos: 1, retain: true },
    );
    expect(mockMqttClient.end).toHaveBeenCalledWith(false, {}, expect.any(Function));
    await expect(handlers.getMqttStatus()).resolves.toMatchObject({ status: 'disconnected' });
  });
});
