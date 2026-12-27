// SPDX-License-Identifier: Apache-2.0
import { ok } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
import { mqttEventForwarding } from '@/main/modules/mqtt/application/mqttEventForwarding';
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
  type QualificationRecoveryRunRecord,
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
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import { mirroredLaneIdentity } from '@/main/modules/settings/application/MirroredSettings';
import { AppSettingsStore } from '@/main/modules/settings/infra/AppSettingsStore';
import { SqliteShotObservationEvidenceOutbox } from '@/main/modules/shot-observation/infra/SqliteShotObservationEvidenceOutbox';
import { type ITimedTargetControl, type TimedTargetState } from '@/main/modules/timed-target';
import { SqliteTimedTargetSequenceRepository } from '@/main/modules/timed-target/infra/SqliteTimedTargetSequenceRepository';
import { TimingProfileService } from '@/main/modules/timing-profiles';
import { StoredTimingProfiles } from '@/main/modules/timing-profiles/infra/StoredTimingProfiles';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { LaneHandlers, IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';
import { mqttContract } from '@/shared/ipc/contracts';

import { buildSession } from '../../../helpers/factories';
import {
  createMockCompetitionRepository,
  createMockSessionRepository,
  createMockSettingsStore,
  createMockIpcRouter,
  registeredHandlers,
  createMockStartup,
  createMockStorage,
  createMockTimerService,
} from '../../../helpers/mockDependencies';

const { mockMqttClient } = vi.hoisted(() => ({
  mockMqttClient: {
    connected: false,
    outgoing: {},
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
  let laneIdentity: LaneIdentity;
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
    storage = createMockStorage();
    settingsStore = createMockSettingsStore();
    laneIdentity = {
      laneId: vi.fn(() => LANE_ID),
      laneAlias: vi.fn(() => undefined),
      laneNumber: vi.fn(() => undefined),
    };
    commandBus = createMockCommandBus();
    queryBus = createMockQueryBus();
    competitionRepository = createMockCompetitionRepository('unconfigured');
    vi.mocked(competitionRepository.findActive).mockResolvedValue(null);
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
    const signalSources = {
      competitions: competitionRepository,
      sessions: sessionRepository,
      assignments: laneAssignments,
      timedTargets: timedTargetControl,
      interruptions: competitionInterruptionControl,
    };
    const malfunctionFiringContext: IMalfunctionFiringContextSource = { prepare: vi.fn() };
    return {
      eventBus,
      ipcRouter,
      laneIdentity,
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
      qualificationRecovery: {
        control: qualificationRecoveryControl,
        adjudication: qualificationRecoveryAdjudicationControl,
        settlement: qualificationRecoverySettlementControl,
        shotOutbox: new SqliteQualificationRecoveryShotOutbox(database),
      },
      safetyStopControl,
      laneSignals: {
        rangeOfficerRequests: new RangeOfficerRequestService(new SqliteRangeOfficerRequestRepository(database)),
        qualificationMalfunction: new QualificationMalfunctionSignalService(
          new SqliteQualificationMalfunctionSignalRepository(database),
        ),
        qualificationMalfunctionContext: new LaneQualificationMalfunctionContextSource(signalSources),
        estComplaint: new EstComplaintSignalService(new SqliteEstComplaintSignalRepository(database)),
        estComplaintContext: new LaneEstComplaintContextSource(signalSources),
      },
      mqttWorkflows: {
        reserveTransfer: new ReserveLaneTransferService(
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
          laneIdentity,
        ),
        malfunctionFiring: new MalfunctionFiringService(
          new SqliteMalfunctionFiringRepository(database),
          malfunctionFiringContext,
          timedTargetControl,
          eventBus,
          undefined,
          (runId) =>
            timedTargetSequenceRepository.findBySequenceId(runId)?.acceptedShots.map((shot) => shot.observationId) ??
            [],
        ),
        shotObservationEvidenceOutbox: new SqliteShotObservationEvidenceOutbox(database),
      },
      timedTargetControl,
      competitionShootOffShotOutbox: new SqliteCompetitionShootOffShotOutbox(database),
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
      'laneIdentity',
      'settingsStore',
      'queryBus',
      'commandBus',
      'competitionRepository',
      'competitionTypes',
      'timerService',
      'competitionInterruptionControl',
      'competitionShootOffControl',
      'qualificationRecovery',
      'safetyStopControl',
      'laneSignals',
      'mqttWorkflows',
      'timedTargetControl',
      'competitionShootOffShotOutbox',
      'timingProfileService',
      'sessionRepository',
    ]);
  });

  it('queries persisted membership before MQTT connects', async () => {
    vi.mocked(storage.get).mockImplementation((key) => (key === 'mqtt.competitionId' ? 'competition-1' : undefined));
    mqttModule.register(moduleDeps(createMockStartup()));
    const handlers = registeredHandlers(ipcRouter, mqttContract);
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
    const handlers = registeredHandlers(ipcRouter, mqttContract);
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

  it.each([
    ['', ''],
    ['lane', '   '],
    ['  ', undefined],
    [undefined, ''],
  ])('refuses blank configured credentials before registering IPC (%#)', (username, password) => {
    vi.stubEnv('SAIKA_MQTT_LANE_USERNAME', username);
    vi.stubEnv('SAIKA_MQTT_LANE_PASSWORD', password);
    try {
      expect(() => mqttModule.register(moduleDeps(createMockStartup()))).toThrow('MQTT credentials');
      expect(ipcRouter.register).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('forwards its broker, cue, safety state and membership events to the renderer', () => {
    expect(mqttModule.register(moduleDeps(createMockStartup()))).toEqual({ eventForwarding: mqttEventForwarding });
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
      const handlers = registeredHandlers(ipcRouter, mqttContract);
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
    return registeredHandlers(ipcRouter, mqttContract);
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
      if (event === 'connect' && !mockMqttClient.connected)
        setTimeout(() => {
          mockMqttClient.connected = true;
          timeline.push('connected');
          callback();
        }, 0);
    });
    return timeline;
  }

  const LANE_ID = '11111111-1111-4111-8111-111111111111';
  const COMPETITION_ID = '22222222-2222-4222-8222-222222222222';
  const laneRetainedStates = [
    `publish saika/lane/${LANE_ID}/hardware/state disconnected retained`,
    `publish saika/lane/${LANE_ID}/safety/state retained`,
    `publish saika/lane/${LANE_ID}/range-officer/request retained`,
    `publish saika/lane/${LANE_ID}/qualification-malfunction/signal retained`,
    `publish saika/lane/${LANE_ID}/est-complaint/signal retained`,
  ];
  const competitionRetainedStates = [
    `publish saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state retained`,
    `publish saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score retained`,
    // The second competition state marks the end of the shot replay.
    `publish saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state retained`,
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
      `subscribe saika/lane/${LANE_ID}/command/+`,
      ...laneRetainedStates,
      ...competitionRetainedStates,
      'event MqttConnected',
    ]);
    timeline.length = 0;
    await handlers.disconnectMqtt();
    // A graceful disconnect does not trigger the broker Will, so the offline state is published first.
    expect(timeline).toEqual([
      `publish saika/lane/${LANE_ID}/hardware/state offline retained`,
      `unsubscribe saika/lane/${LANE_ID}/command/+`,
      'event MqttDisconnected',
    ]);
  });

  it.each([
    'same',
    'broker',
    'lane',
    'competition',
    'session',
    'broker after socket close',
    'broker while reconnecting',
    'same while reconnecting',
  ] as const)(
    'limits manual reconnect replay to the disconnected broker, Lane and competition (changed: %s)',
    async (changed) => {
      const brokerUrl = 'mqtt://actual:1883';
      const anotherId = '33333333-3333-4333-8333-333333333333';
      const evidence = (competitionId: string) => ({
        competitionContext: { competitionId, stageIndex: 0, seriesIndex: 0 },
      });
      let session = buildSession().recordShot(
        new ImpactPoint(1, -1),
        new Score(101),
        new Date(Date.now() - 60000),
        undefined,
        false,
        Mode.sighting(),
        evidence(COMPETITION_ID),
      );
      const active = (competitionId: string) => {
        const state = CompetitionState.create(competitionId, session.id, BR60S.config);
        vi.mocked(competitionRepository.findActive).mockResolvedValue(state);
        vi.mocked(competitionRepository.findById).mockResolvedValue(state);
        vi.mocked(sessionRepository.findById).mockResolvedValue(session);
      };
      active(COMPETITION_ID);
      recordTimeline();
      const handlers = registerConnection();
      await handlers.connectMqtt({ brokerUrl });
      if (changed === 'broker after socket close') {
        mockMqttClient.unsubscribeAsync.mockImplementationOnce(async () => {
          mockMqttClient.connected = false;
          for (const [event, callback] of mockMqttClient.on.mock.calls) {
            if (event === 'close') callback();
          }
        });
      }
      if (changed.endsWith('while reconnecting')) {
        mockMqttClient.connected = false;
        for (const [event, callback] of mockMqttClient.on.mock.calls) {
          if (event === 'close') callback();
        }
      } else await handlers.disconnectMqtt();
      mockMqttClient.publishAsync.mockClear();

      if (changed === 'lane') vi.mocked(laneIdentity.laneId).mockReturnValue(anotherId);
      if (changed === 'session') session = buildSession();
      const when = new Date();
      const id = changed === 'competition' ? anotherId : COMPETITION_ID;
      session = session.recordShot(
        new ImpactPoint(2, -2),
        new Score(100),
        when,
        undefined,
        false,
        Mode.sighting(),
        evidence(id),
      );
      active(id);
      await handlers.connectMqtt({ brokerUrl: changed.startsWith('broker') ? 'mqtt://new:1883' : brokerUrl });
      await handlers.disconnectMqtt();

      const replayed = mockMqttClient.publishAsync.mock.calls
        .filter(([topic]) => topic.endsWith('/shot'))
        .map(([topic, payload]) => ({ topic, ...JSON.parse(payload as string) }));
      const expected = expect.objectContaining({
        topic: `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/shot`,
        shotId: session.allShots.at(-1)!.id,
        timestamp: when.toISOString(),
        isReplay: true,
      });
      expect(replayed).toEqual(changed.startsWith('same') ? [expected] : []);
    },
  );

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
      laneId: LANE_ID,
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
    const handlers = registeredHandlers(ipcRouter, mqttContract);
    await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });

    const replayed = mockMqttClient.publishAsync.mock.calls
      .filter(([topic]) => topic === `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/shot`)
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
    expect(await handlers.getMqttStatus()).toMatchObject({ status: 'connected', brokerUrl: 'mqtt://localhost:1883' });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'MqttConnected', brokerUrl: 'mqtt://localhost:1883' }),
    );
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
    const handlers = registerConnection();
    await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });
    mockMqttClient.publishAsync.mockImplementation(async (topic: string) => {
      if (topic.endsWith('/range-officer/request')) throw new Error('broker rejected');
    });
    logger.warn.mockClear();

    const requested = await handlers.requestRangeOfficer({ category: 'SAFETY', message: 'Check lane' });
    expect(requested).toMatchObject({ status: 'ACTIVE', laneId: LANE_ID });
    ok(requested.requestId !== null);
    const cleared = await handlers.clearRangeOfficerRequest({ requestId: requested.requestId });
    expect(cleared).toMatchObject({ status: 'CLEARED', requestId: requested.requestId });

    expect(logger.warn.mock.calls).toEqual([
      [
        '[MQTT Module] Range Officer request retained locally for retry',
        'mqtt',
        { error: `Failed to publish message to topic: saika/lane/${LANE_ID}/range-officer/request` },
      ],
      [
        '[MQTT Module] Cleared Range Officer request retained locally for retry',
        'mqtt',
        { error: `Failed to publish message to topic: saika/lane/${LANE_ID}/range-officer/request` },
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

  it('keeps the saved Lane ID, its topics and its subscription when MQTT settings are saved while connected', async () => {
    const OTHER_LANE_ID = '33333333-3333-4333-8333-333333333333';
    const directory = mkdtempSync(join(tmpdir(), 'saika-lane-mqtt-settings-'));
    try {
      storage = createMockStorage({ 'mqtt.laneId': LANE_ID });
      const store = new AppSettingsStore({ filePath: join(directory, 'settings.json'), storage });
      store.initialize();
      settingsStore = store;
      laneIdentity = mirroredLaneIdentity(storage);
      let connecting = true;
      mockMqttClient.on.mockImplementation((event: string, callback: () => void) => {
        // Only the client connection completes; the reconnect republish is not under test.
        if (event === 'connect' && connecting) {
          connecting = false;
          setTimeout(() => {
            mockMqttClient.connected = true;
            callback();
          }, 0);
        }
      });
      mqttModule.register(moduleDeps());
      const handlers = registeredHandlers(ipcRouter, mqttContract);
      await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883', laneAlias: 'Lane 4' });
      mockMqttClient.publishAsync.mockClear();
      mockMqttClient.subscribeAsync.mockClear();
      mockMqttClient.unsubscribeAsync.mockClear();

      await handlers.saveMqttSettings({
        enabled: true,
        brokerUrl: 'mqtt://localhost:1883',
        laneAlias: 'Renamed',
        autoConnect: false,
        laneId: OTHER_LANE_ID,
      });

      // The saved Lane ID takes precedence over the incoming one; only the alias changes.
      expect(store.getMqttSettings()).toMatchObject({ laneId: LANE_ID, laneAlias: 'Renamed' });
      await expect(handlers.getMqttSettings()).resolves.toEqual(store.getMqttSettings());
      const published = () =>
        mockMqttClient.publishAsync.mock.calls.map(([topic, payload]) => {
          const { laneId, laneAlias, status } = JSON.parse(payload as string) as Record<string, unknown>;
          return { topic, laneId, ...(laneAlias !== undefined ? { laneAlias } : {}), ...(status ? { status } : {}) };
        });
      expect(published()).toEqual([
        { topic: `saika/lane/${LANE_ID}/hardware/state`, laneId: LANE_ID, laneAlias: 'Renamed' },
      ]);
      await expect(handlers.getMqttStatus()).resolves.toMatchObject({ status: 'connected', laneId: LANE_ID });
      expect(mockMqttClient.subscribeAsync).not.toHaveBeenCalled();
      expect(mockMqttClient.unsubscribeAsync).not.toHaveBeenCalled();

      // Commands are still taken for the saved Lane ID and not for the requested one.
      mockMqttClient.publishAsync.mockClear();
      const listeners = mockMqttClient.on.mock.calls
        .filter(([event]) => event === 'message')
        .map(([, listener]) => listener as (topic: string, payload: Buffer) => void);
      const probe = (laneId: string, commandId: string) => {
        const command = {
          commandId,
          issuedBy: 'director',
          issuedAt: new Date().toISOString(),
          directorSentAt: new Date().toISOString(),
        };
        for (const listener of listeners)
          listener(`saika/lane/${laneId}/command/probe-clock`, Buffer.from(JSON.stringify(command)));
      };
      probe(OTHER_LANE_ID, '44444444-4444-4444-8444-444444444444');
      probe(LANE_ID, '55555555-5555-4555-8555-555555555555');
      const acknowledgement = `saika/lane/${LANE_ID}/command/probe-clock/acknowledgement`;
      await vi.waitFor(() =>
        expect(published()).toEqual([
          { topic: acknowledgement, laneId: LANE_ID, status: 'executing' },
          { topic: acknowledgement, laneId: LANE_ID, status: 'done' },
        ]),
      );
      await handlers.disconnectMqtt();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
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
    const handlers = registeredHandlers(ipcRouter, mqttContract);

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

  it('publishes every retained Lane topic in a fixed order on connect', async () => {
    joinActiveCompetition();
    const shot = Shot.create({
      impactPoint: new ImpactPoint(1, -1),
      score: new Score(101),
      mode: Mode.sighting(),
      timestamp: new Date('2026-09-03T01:00:00.000Z'),
      shotNumber: 1,
      seriesNumber: 1,
      innerTen: false,
      competitionContext: { competitionId: COMPETITION_ID, stageIndex: 0, seriesIndex: 0 },
    });
    vi.mocked(sessionRepository.findById).mockResolvedValue({ id: 'session-1', allShots: [shot] } as never);
    storage.set('mqtt.assignment', {
      competitionId: COMPETITION_ID,
      athlete: { id: 'athlete-12', name: 'Test Athlete', startNumber: 12 },
      assignedAt: '2026-09-03T00:00:00.000Z',
    });
    vi.mocked(timedTargetControl.getState).mockReturnValue(timedTargetState());
    vi.mocked(qualificationRecoveryControl.getLatest).mockReturnValue(qualificationRecoveryRun());
    const timeline = recordTimeline();
    const handlers = registerConnection();
    await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });

    const competitionLane = `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}`;
    expect(timeline).toEqual([
      'connected',
      ...laneRetainedStates,
      `publish ${competitionLane}/timed-target/state retained`,
      `publish ${competitionLane}/qualification-recovery/state retained`,
      `subscribe saika/lane/${LANE_ID}/command/+`,
      ...laneRetainedStates,
      `publish ${competitionLane}/timed-target/state retained`,
      `publish ${competitionLane}/qualification-recovery/state retained`,
      `publish ${competitionLane}/state retained`,
      `publish ${competitionLane}/score retained`,
      `publish saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/assignment retained`,
      `publish ${competitionLane}/shot`,
      `publish ${competitionLane}/state retained`,
      'event MqttConnected',
    ]);
    expect(timedTargetControl.getState).toHaveBeenNthCalledWith(1, undefined);
    expect(timedTargetControl.getState).toHaveBeenNthCalledWith(2, COMPETITION_ID);
    expect(qualificationRecoveryControl.getLatest).toHaveBeenNthCalledWith(1, undefined);
    expect(qualificationRecoveryControl.getLatest).toHaveBeenNthCalledWith(2, COMPETITION_ID);
    await handlers.disconnectMqtt();
  });

  function timedTargetState(): TimedTargetState {
    return {
      sequenceId: '33333333-3333-4333-8333-333333333333',
      competitionId: COMPETITION_ID,
      programId: 'P25_MATCH_RAPID_3_7',
      programLabel: 'Rapid-fire competition series',
      purpose: 'MATCH',
      stageIndex: 2,
      seriesIndex: 0,
      targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
      ruleReference: '6.4.12(c), 6.4.13, 8.7.6.4(i)',
      phase: 'CANCELLED',
      signal: 'RED',
      shotWindowOpen: false,
      exposureIndex: null,
      exposureCount: 5,
      acceptedShotsInExposure: 0,
      loadAt: new Date('2026-09-03T00:00:00.000Z'),
      attentionAt: new Date('2026-09-03T00:01:00.000Z'),
      completesAt: new Date('2026-09-03T00:01:50.700Z'),
      nextLoadAllowedAt: new Date('2026-09-03T00:02:50.700Z'),
      nextTransitionAt: null,
      terminalReason: 'Cancelled by Director',
    };
  }

  function qualificationRecoveryRun(): QualificationRecoveryRunRecord {
    const runId = '33333333-3333-4333-8333-333333333333';
    return {
      runId,
      sequenceId: runId,
      decisionId: '44444444-4444-4444-8444-444444444444',
      interruptionId: '55555555-5555-4555-8555-555555555555',
      competitionId: COMPETITION_ID,
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
      executionProgramId: 'P25_MATCH_PRECISION_240',
      expectedSeriesShotLimit: 5,
      expectedRecordedShots: 3,
      authorization: {
        phase: 'SERIES_RECOVERY',
        seriesRecovery: {
          treatment: 'COMPLETE_REMAINING_SHOTS',
          shotsToFire: 2,
          execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 48, totalSeconds: 96 },
        },
      },
      targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
      loadAt: new Date('2026-09-03T01:00:00.000Z'),
      officialName: 'Jury Member',
      decisionRuleReference: '8.8.1(c-d)',
      decidedAt: new Date('2026-09-03T00:59:00.000Z'),
      startedAt: new Date('2026-09-03T00:59:30.000Z'),
      status: 'RUNNING',
      terminalReason: null,
      terminalAt: null,
      shots: [],
    };
  }

  describe('Lane-owned signal IPC handlers', () => {
    const NOW = '2026-09-04T01:02:03.000Z';
    const OTHER_ID = '99999999-9999-4999-8999-999999999999';
    const RETAINED = { qos: 1, retain: true };
    const CLEARED_VIEW = {
      schemaVersion: 1,
      laneId: LANE_ID,
      status: 'CLEARED',
      message: null,
      clearedAt: null,
      clearedBy: null,
      publishedAt: NOW,
    };

    type SignalHandlers = LaneHandlers<typeof mqttContract>;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(NOW));
      mockMqttClient.on.mockImplementation((event: string, callback: () => void) => {
        if (event === 'connect')
          setTimeout(() => {
            mockMqttClient.connected = true;
            callback();
          }, 0);
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function registerSignals(): SignalHandlers {
      mqttModule.register(moduleDeps());
      return registeredHandlers(ipcRouter, mqttContract);
    }

    async function connectSignals(): Promise<SignalHandlers> {
      const handlers = registerSignals();
      await handlers.connectMqtt({ brokerUrl: 'mqtt://localhost:1883' });
      mockMqttClient.publishAsync.mockClear();
      logger.warn.mockClear();
      return handlers;
    }

    /** Joins an active competition with an assigned athlete, so the Lane can capture a signal context. */
    function assignAthlete(): void {
      joinActiveCompetition();
      storage.set('mqtt.assignment', {
        competitionId: COMPETITION_ID,
        athlete: { id: 'athlete-12', name: 'Test Athlete', startNumber: 12 },
        assignedAt: '2026-09-03T00:00:00.000Z',
      });
    }

    function retained(path: string): Array<{ payload: unknown; options: unknown }> {
      return mockMqttClient.publishAsync.mock.calls
        .filter(([topic]) => topic === `saika/lane/${LANE_ID}/${path}`)
        .map(([, payload, options]) => ({ payload: JSON.parse(payload as string), options }));
    }

    const capturedContext = expect.objectContaining({
      competitionId: COMPETITION_ID,
      participantId: 'athlete-12',
      participantName: 'Test Athlete',
      startNumber: '12',
    });

    it('serves, requests and clears the Range Officer request, publishing each change retained', async () => {
      const handlers = await connectSignals();
      const none = { ...CLEARED_VIEW, requestId: null, category: null, requestedAt: null };
      await expect(handlers.getRangeOfficerRequest()).resolves.toEqual(none);

      const requested = await handlers.requestRangeOfficer({ category: 'TARGET', message: 'Check the target' });
      expect(requested).toEqual({
        ...none,
        status: 'ACTIVE',
        requestId: expect.any(String),
        category: 'TARGET',
        message: 'Check the target',
        requestedAt: NOW,
      });
      await expect(handlers.getRangeOfficerRequest()).resolves.toEqual(requested);
      await expect(handlers.requestRangeOfficer({ category: 'OTHER' })).rejects.toMatchObject({
        message: `Range Officer request ${requested.requestId} is already active`,
      });
      await expect(handlers.clearRangeOfficerRequest({ requestId: OTHER_ID })).rejects.toMatchObject({
        message: `Request ${OTHER_ID} does not match active request ${requested.requestId}`,
      });

      ok(requested.requestId !== null);
      const cleared = await handlers.clearRangeOfficerRequest({ requestId: requested.requestId });
      expect(cleared).toEqual({ ...requested, status: 'CLEARED', clearedAt: NOW, clearedBy: 'Lane user' });
      await expect(handlers.getRangeOfficerRequest()).resolves.toEqual(cleared);
      await expect(handlers.clearRangeOfficerRequest({ requestId: requested.requestId })).rejects.toMatchObject({
        message: 'No active Range Officer request to clear',
      });

      expect(retained('range-officer/request')).toEqual([
        { payload: { ...requested, laneId: LANE_ID }, options: RETAINED },
        { payload: { ...cleared, laneId: LANE_ID }, options: RETAINED },
      ]);
      expect(mockMqttClient.publishAsync).toHaveBeenCalledTimes(2);
      expect(logger.warn).not.toHaveBeenCalled();
      await handlers.disconnectMqtt();
    });

    it('serves, declares and clears a qualification malfunction, publishing each change retained', async () => {
      assignAthlete();
      const handlers = await connectSignals();
      const none = { ...CLEARED_VIEW, signalId: null, context: null, signalledAt: null };
      await expect(handlers.getQualificationMalfunctionSignal()).resolves.toEqual(none);

      const declared = await handlers.declareQualificationMalfunction({ message: 'Failure to fire' });
      expect(declared).toEqual({
        ...none,
        status: 'ACTIVE',
        signalId: expect.any(String),
        context: capturedContext,
        message: 'Failure to fire',
        signalledAt: NOW,
      });
      await expect(handlers.getQualificationMalfunctionSignal()).resolves.toEqual(declared);
      await expect(handlers.declareQualificationMalfunction({})).rejects.toMatchObject({
        message: `Qualification malfunction signal ${declared.signalId} is already active`,
      });
      await expect(handlers.clearQualificationMalfunctionSignal({ signalId: OTHER_ID })).rejects.toMatchObject({
        message: `Signal ${OTHER_ID} does not match active signal ${declared.signalId}`,
      });

      ok(declared.signalId !== null);
      const cleared = await handlers.clearQualificationMalfunctionSignal({ signalId: declared.signalId });
      expect(cleared).toEqual({ ...declared, status: 'CLEARED', clearedAt: NOW, clearedBy: 'Lane user' });
      await expect(handlers.getQualificationMalfunctionSignal()).resolves.toEqual(cleared);
      await expect(handlers.clearQualificationMalfunctionSignal({ signalId: declared.signalId })).rejects.toMatchObject(
        { message: 'No active qualification malfunction signal to clear' },
      );

      expect(retained('qualification-malfunction/signal')).toEqual([
        { payload: { ...declared, laneId: LANE_ID }, options: RETAINED },
        { payload: { ...cleared, laneId: LANE_ID }, options: RETAINED },
      ]);
      expect(mockMqttClient.publishAsync).toHaveBeenCalledTimes(2);
      expect(logger.warn).not.toHaveBeenCalled();
      await handlers.disconnectMqtt();
    });

    it('serves, declares and clears an EST complaint, publishing each change retained', async () => {
      assignAthlete();
      const handlers = await connectSignals();
      const none = { ...CLEARED_VIEW, signalId: null, issue: null, context: null, signalledAt: null };
      await expect(handlers.getEstComplaintSignal()).resolves.toEqual(none);
      await expect(handlers.getEstComplaintContext()).resolves.toEqual(capturedContext);

      const declared = await handlers.declareEstComplaint({ issue: 'SHOT_VALUE', message: 'Value looks wrong' });
      expect(declared).toEqual({
        ...none,
        status: 'ACTIVE',
        signalId: expect.any(String),
        issue: 'SHOT_VALUE',
        context: capturedContext,
        message: 'Value looks wrong',
        signalledAt: NOW,
      });
      await expect(handlers.getEstComplaintSignal()).resolves.toEqual(declared);
      await expect(handlers.declareEstComplaint({ issue: 'OTHER' })).rejects.toMatchObject({
        message: `EST complaint signal ${declared.signalId} is already active`,
      });
      await expect(handlers.clearEstComplaintSignal({ signalId: OTHER_ID })).rejects.toMatchObject({
        message: `Signal ${OTHER_ID} does not match active signal ${declared.signalId}`,
      });

      ok(declared.signalId !== null);
      const cleared = await handlers.clearEstComplaintSignal({ signalId: declared.signalId });
      expect(cleared).toEqual({ ...declared, status: 'CLEARED', clearedAt: NOW, clearedBy: 'Lane user' });
      await expect(handlers.getEstComplaintSignal()).resolves.toEqual(cleared);
      await expect(handlers.clearEstComplaintSignal({ signalId: declared.signalId })).rejects.toMatchObject({
        message: 'No active EST complaint signal to clear',
      });

      expect(retained('est-complaint/signal')).toEqual([
        { payload: { ...declared, laneId: LANE_ID }, options: RETAINED },
        { payload: { ...cleared, laneId: LANE_ID }, options: RETAINED },
      ]);
      expect(mockMqttClient.publishAsync).toHaveBeenCalledTimes(2);
      expect(logger.warn).not.toHaveBeenCalled();
      await handlers.disconnectMqtt();
    });

    it('captures the Lane context before it checks for an active signal', async () => {
      assignAthlete();
      const handlers = await connectSignals();
      const malfunction = await handlers.declareQualificationMalfunction({});
      const complaint = await handlers.declareEstComplaint({ issue: 'OTHER' });
      mockMqttClient.publishAsync.mockClear();
      vi.mocked(competitionRepository.findActive).mockResolvedValue(null);

      await expect(handlers.declareQualificationMalfunction({})).rejects.toMatchObject({
        message: 'A qualification malfunction can only be declared during an active competition',
      });
      await expect(handlers.declareEstComplaint({ issue: 'OTHER' })).rejects.toMatchObject({
        message: 'An EST complaint can only be declared during an active competition',
      });

      await expect(handlers.getQualificationMalfunctionSignal()).resolves.toEqual(malfunction);
      await expect(handlers.getEstComplaintSignal()).resolves.toEqual(complaint);
      expect(mockMqttClient.publishAsync).not.toHaveBeenCalled();
      await handlers.disconnectMqtt();
    });

    it.each([
      {
        topic: 'qualification-malfunction/signal',
        declare: (handlers: SignalHandlers) => handlers.declareQualificationMalfunction({}),
        clear: (handlers: SignalHandlers, signalId: string) =>
          handlers.clearQualificationMalfunctionSignal({ signalId }),
        warnings: [
          '[MQTT Module] Qualification malfunction signal retained locally for retry',
          '[MQTT Module] Cleared qualification malfunction signal retained locally for retry',
        ],
      },
      {
        topic: 'est-complaint/signal',
        declare: (handlers: SignalHandlers) => handlers.declareEstComplaint({ issue: 'TARGET_FAILURE' }),
        clear: (handlers: SignalHandlers, signalId: string) => handlers.clearEstComplaintSignal({ signalId }),
        warnings: [
          '[MQTT Module] EST complaint signal retained locally for retry',
          '[MQTT Module] Cleared EST complaint signal retained locally for retry',
        ],
      },
    ])('keeps the $topic signal locally and warns when its retained publication fails', async (signal) => {
      assignAthlete();
      const handlers = await connectSignals();
      mockMqttClient.publishAsync.mockImplementation(async (topic: string) => {
        if (topic.endsWith(`/${signal.topic}`)) throw new Error('broker rejected');
      });

      const declared = await signal.declare(handlers);
      expect(declared).toMatchObject({ status: 'ACTIVE', laneId: LANE_ID });
      ok(declared.signalId !== null);
      const cleared = await signal.clear(handlers, declared.signalId);
      expect(cleared).toMatchObject({ status: 'CLEARED', signalId: declared.signalId, clearedBy: 'Lane user' });

      const error = { error: `Failed to publish message to topic: saika/lane/${LANE_ID}/${signal.topic}` };
      expect(logger.warn.mock.calls).toEqual([
        [signal.warnings[0], 'mqtt', error],
        [signal.warnings[1], 'mqtt', error],
      ]);
      mockMqttClient.publishAsync.mockResolvedValue(undefined);
      await handlers.disconnectMqtt();
    });

    it('returns the Range Officer view without schema parsing, unlike the other signal views', async () => {
      vi.mocked(laneIdentity.laneId).mockReturnValue('lane-4');
      const handlers = registerSignals();

      await expect(handlers.getRangeOfficerRequest()).resolves.toMatchObject({ laneId: 'lane-4', status: 'CLEARED' });
      await expect(handlers.getQualificationMalfunctionSignal()).rejects.toMatchObject({ name: 'ZodError' });
      await expect(handlers.getEstComplaintSignal()).rejects.toMatchObject({ name: 'ZodError' });
    });
  });
});
