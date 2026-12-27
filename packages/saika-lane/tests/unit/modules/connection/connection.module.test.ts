// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { createShotRecordedHandler } from '@/main/modules/competition/application/CompetitionEventHandlers';
import { createStartStageHandler } from '@/main/modules/competition/application/handlers/StartStageHandler';
import { SessionLifecycleService } from '@/main/modules/competition/application/SessionLifecycleService';
import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { BR60S, R3P_FINAL } from '@/main/modules/competition/domain/competitionTypes';
import { ConnectSavedTargetToken, ConnectToTargetToken, DisconnectFromTargetToken } from '@/main/modules/connection';
import { connectionEventForwarding } from '@/main/modules/connection/application/connectionEventForwarding';
import { connectionModule } from '@/main/modules/connection/connection.module';
import { Connection } from '@/main/modules/connection/domain/Connection';
import type { USBPortInfo } from '@/main/modules/connection/domain/IUSBConnectionManager';
import { SessionContextCache } from '@/main/modules/connection/infra/SessionContextCache';
import { RecordShotToken } from '@/main/modules/session';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { SqliteShotObservationRepository } from '@/main/modules/shot-observation/infra/SqliteShotObservationRepository';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';
import { scheduleAutoConnect } from '@/main/startup/scheduleAutoConnect';
import { connectionContract, eventsContract } from '@/shared/ipc/contracts';

import { athleteCompetition } from '../../../helpers/athleteCompetition';
import { buildSession } from '../../../helpers/factories';
import {
  createIdleShotRoutingReaders,
  createMockCommandBus,
  createMockCompetitionRepository,
  createMockConnectionRepository,
  createMockEventBus,
  createMockIpcRouter,
  createMockSessionRepository,
  createMockSettingsStore,
  createMockUSBManager,
} from '../../../helpers/mockDependencies';

describe('connection.module', () => {
  let commandBus: ReturnType<typeof createMockCommandBus>;
  let database: Database.Database;
  let eventBus: ReturnType<typeof createMockEventBus>;
  let ipcRouter: ReturnType<typeof createMockIpcRouter>;
  let connectionRepository: ReturnType<typeof createMockConnectionRepository>;
  let sessionRepository: ReturnType<typeof createMockSessionRepository>;
  let competitionRepository: ReturnType<typeof createMockCompetitionRepository>;
  let usbManager: ReturnType<typeof createMockUSBManager>;
  let getInterruption: Mock;
  let mockWebContentsSend: Mock;
  let mockIsDestroyed: Mock;
  let mainWindow: { isDestroyed: Mock; webContents: { send: Mock } };

  beforeEach(() => {
    commandBus = createMockCommandBus();
    database = createSqliteDb(':memory:');
    eventBus = createMockEventBus();
    ipcRouter = createMockIpcRouter();
    connectionRepository = createMockConnectionRepository();
    sessionRepository = createMockSessionRepository();
    competitionRepository = createMockCompetitionRepository();
    usbManager = createMockUSBManager();
    getInterruption = vi.fn(() => null);
    mockWebContentsSend = vi.fn();
    mockIsDestroyed = vi.fn().mockReturnValue(false);
    mainWindow = {
      isDestroyed: mockIsDestroyed,
      webContents: { send: mockWebContentsSend },
    };
    vi.clearAllMocks();
    mockIsDestroyed.mockReturnValue(false);
  });

  afterEach(() => {
    database.close();
  });

  describe('metadata', () => {
    it('should have name "connection"', () => {
      expect(connectionModule.name).toBe('connection');
    });

    it('should declare correct dependencies', () => {
      expect(connectionModule.deps).toEqual([
        'adapterRegistry',
        'commandBus',
        'shotObservationRepository',
        'startup',
        'sessionContextCache',
        'eventBus',
        'connectionRepository',
        'sessionRepository',
        'competitionRepository',
        'competitionInterruptionControl',
        'competitionShootOffControl',
        'timedTargetControl',
        'safetyStopControl',
        'usbManager',
        'ipcRouter',
        'mainWindow',
      ]);
    });
  });

  describe('register', () => {
    function registerModule(readyForIntake = true, startupStatus: () => string = () => 'READY') {
      const sessionContextCache = new SessionContextCache(eventBus);
      const ready = sessionContextCache.bootstrap(sessionRepository, competitionRepository, {
        get: getInterruption,
      } as never);
      const { safetyStopReader, shootOffReader, timedTargetReader } = createIdleShotRoutingReaders();
      return connectionModule.register({
        sessionContextCache,
        startup: {
          isReady: () => readyForIntake,
          snapshot: async () => {
            await ready;
            return { status: startupStatus() };
          },
        },
        commandBus,
        shotObservationRepository: new SqliteShotObservationRepository(database),
        eventBus,
        connectionRepository,
        sessionRepository,
        competitionRepository,
        competitionInterruptionControl: { get: getInterruption },
        safetyStopControl: safetyStopReader,
        competitionShootOffControl: shootOffReader,
        timedTargetControl: timedTargetReader,
        usbManager,
        ipcRouter,
        mainWindow,
      } as never);
    }

    function persistStage(scored: boolean) {
      const session = buildSession();
      let competition = CompetitionState.create('competition-1', session.id, BR60S.config).startStage();
      if (scored) competition = competition.endStage().advanceToNextStage().startNextSeries();
      vi.mocked(competitionRepository.findActive).mockResolvedValue(competition);
      vi.mocked(sessionRepository.findById).mockResolvedValue(session);
      return { competition, session };
    }

    async function registerWithStage(scored: boolean) {
      persistStage(scored);
      registerModule();
      const provider = vi.mocked(usbManager.setSessionContextProvider).mock.calls[0]![0];
      await vi.waitFor(() => expect(provider().mode.value).toBe(scored ? 'MATCH' : 'SIGHTING'));
      return provider;
    }

    it('delivers to current USB subscriptions and waits for async shot listeners', async () => {
      const shot = { x: 0, y: 1, timestamp: new Date() };
      const received: number[] = [];
      const listener = async () => {
        await Promise.resolve();
        received.push(1);
      };
      const off = usbManager.on('data', listener);
      usbManager.on('data', () => {
        received.push(2);
      });
      await usbManager.emit('data', shot);
      expect(received).toEqual([2, 1]);
      off();
      await usbManager.emit('data', shot);
      expect(received).toEqual([2, 1, 2]);
      usbManager.on('data', listener);
      await usbManager.emit('data', shot);
      expect(received).toEqual([2, 1, 2, 2, 1]);
    });

    it('drops target data while startup is ERROR', async () => {
      persistStage(true);
      registerModule(false);
      expect(usbManager.hasListener('data')).toBe(true);
      await usbManager.emit('data', { x: 0, y: 0, score: 100, mode: 'MATCH', timestamp: new Date() });
      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it('forwards its connection events to the renderer', () => {
      expect(registerModule()).toEqual({ eventForwarding: connectionEventForwarding });
    });

    it('registers a separate handler for the saved device at startup', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledTimes(3);
      expect(commandBus.register).toHaveBeenCalledWith(ConnectSavedTargetToken, expect.any(Function));
    });

    it('should register ConnectToTarget command handler', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledWith(ConnectToTargetToken, expect.any(Function));
    });

    describe('startup device discovery', () => {
      const saved = { portName: 'COM1', manufacturer: 'KOHTO', deviceId: 'MT201', serialNumber: 'KNOWN' } as const;
      const moved = { ...saved, portName: 'COM2' };
      const ready = Promise.resolve({
        status: 'READY' as const,
        error: null,
        competitionId: null,
        sessionId: null,
        currentSeriesStartIndex: 0,
        canFinish: false,
      });

      function discover() {
        commandBus = new CommandBus();
        registerModule();
        const settings = createMockSettingsStore();
        vi.mocked(settings.getConnectionSettings).mockReturnValue(saved);
        let finishScan!: () => void;
        const ports = new Promise<USBPortInfo[]>((resolve) => {
          finishScan = () => resolve([{ path: moved.portName, serialNumber: moved.serialNumber }]);
        });
        usbManager.listPorts.mockReturnValue(ports);
        const completed = scheduleAutoConnect(settings, usbManager, commandBus, ready);
        return { settings, finishScan, completed };
      }

      it.each([false, true])('keeps a manual choice made during a port scan (then disconnected=%s)', async (close) => {
        const { settings, finishScan, completed } = discover();
        await vi.waitFor(() => expect(usbManager.listPorts).toHaveBeenCalledOnce());
        const manufacturer = TargetManufacturer.kohto();
        const manual = Connection.create({ manufacturer, portPath: 'COM3', baudRate: 9600 }).connect();
        usbManager.connect.mockResolvedValue(manual);
        await commandBus.execute(ConnectToTargetToken, { manufacturer, portName: 'COM3' });
        if (close) {
          vi.mocked(connectionRepository.findById).mockResolvedValue(manual);
          await commandBus.execute(DisconnectFromTargetToken, { connectionId: manual.id });
        }

        finishScan();
        await completed;

        expect(settings.saveConnectionSettings).not.toHaveBeenCalled();
        expect(usbManager.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ portName: 'COM3' }));
        expect(usbManager.sendMode).toHaveBeenCalledOnce();
      });

      it('yields if a manual connection starts during the saved run check', async () => {
        commandBus = new CommandBus();
        registerModule();
        const manufacturer = TargetManufacturer.kohto();
        const manual = Connection.create({ manufacturer, portPath: 'COM3', baudRate: 9600 }).connect();
        usbManager.connect.mockResolvedValue(manual);

        const automatic = commandBus.execute(ConnectSavedTargetToken, { manufacturer, portName: 'COM2' });
        const selected = commandBus.execute(ConnectToTargetToken, { manufacturer, portName: 'COM3' });

        await expect(automatic).resolves.toBeNull();
        await expect(selected).resolves.toEqual({ connectionId: manual.id });
        expect(usbManager.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ portName: 'COM3' }));
      });

      it.each(['connected', 'failed', 'replaced', 'unwritable'])(
        'refreshes only a live saved port (%s)',
        async (outcome) => {
          const { settings, finishScan, completed } = discover();
          if (outcome === 'failed') usbManager.connect.mockRejectedValue(new Error('port unavailable'));
          else
            usbManager.connect.mockResolvedValue(
              Connection.create({
                manufacturer: TargetManufacturer.kohto(),
                portPath: 'COM2',
                baudRate: 9600,
              }).connect(),
            );
          if (outcome === 'replaced') {
            vi.mocked(eventBus.emit).mockImplementation((event) => {
              if (event.type === 'ConnectionEstablished') usbManager.isCurrentConnection.mockReturnValue(false);
            });
          }
          if (outcome === 'unwritable') {
            vi.mocked(settings.saveConnectionSettings).mockImplementation(() => {
              throw new Error('settings unavailable');
            });
          }
          finishScan();
          await expect(completed).resolves.toBeUndefined();

          expect(usbManager.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ portName: 'COM2' }));
          const refreshed = outcome === 'connected' || outcome === 'unwritable';
          expect(vi.mocked(settings.saveConnectionSettings).mock.calls).toEqual(refreshed ? [[moved]] : []);
          expect(usbManager.disconnect).not.toHaveBeenCalled();
        },
      );
    });

    it('should use the cached competition mode for an initial connection', async () => {
      persistStage(true);
      registerModule();

      (eventBus.emit as Mock)({
        type: 'SessionStarted',
        aggregateId: 'session-1',
        discipline: { value: 'BEAM_PISTOL_10M' },
        timestamp: Date.now(),
      });
      (eventBus.emit as Mock)({
        type: 'PhaseChanged',
        aggregateId: 'competition-1',
        previousPhase: 'SERIES_ENTERED',
        newPhase: 'ACTIVE',
        stageIndex: 1,
        seriesIndex: 1,
        stageName: 'Match',
        scored: true,
        timestamp: Date.now(),
      });
      vi.mocked(usbManager.sendMode).mockClear();

      const connection = Connection.create({
        manufacturer: TargetManufacturer.kohto(),
        portPath: 'COM3',
        baudRate: 115200,
        deviceId: 'BPT216',
      }).connect();
      vi.mocked(usbManager.connect).mockResolvedValue(connection);
      const connectHandler = vi
        .mocked(commandBus.register)
        .mock.calls.find((call) => call[0] === ConnectToTargetToken)?.[1] as
        | ((input: {
            portName: string;
            manufacturer: TargetManufacturer;
            baudRate?: number;
            deviceId?: string;
          }) => Promise<void>)
        | undefined;

      await connectHandler?.({
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        baudRate: 115200,
        deviceId: 'BPT216',
      });

      expect(usbManager.sendMode).toHaveBeenCalledWith(Mode.match());
    });

    it('should await persisted competition mode recovery before the initial connection', async () => {
      const session = buildSession();
      const competition = CompetitionState.create('competition-1', session.id, BR60S.config)
        .startStage()
        .endStage()
        .advanceToNextStage()
        .startNextSeries();
      competitionRepository.findActive = vi.fn().mockResolvedValue(competition);
      sessionRepository.findById = vi.fn().mockResolvedValue(session);
      registerModule();

      const connection = Connection.create({
        manufacturer: TargetManufacturer.kohto(),
        portPath: 'COM3',
        baudRate: 115200,
        deviceId: 'BPT216',
      }).connect();
      vi.mocked(usbManager.connect).mockResolvedValue(connection);
      const connectHandler = vi
        .mocked(commandBus.register)
        .mock.calls.find((call) => call[0] === ConnectToTargetToken)?.[1] as
        | ((input: {
            portName: string;
            manufacturer: TargetManufacturer;
            baudRate?: number;
            deviceId?: string;
          }) => Promise<void>)
        | undefined;

      await connectHandler?.({
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        baudRate: 115200,
        deviceId: 'BPT216',
      });

      expect(sessionRepository.findById).toHaveBeenCalledWith(session.id);
      expect(usbManager.sendMode).toHaveBeenCalledWith(Mode.match());
    });

    it('should register DisconnectFromTarget command handler', () => {
      registerModule();

      expect(commandBus.register).toHaveBeenCalledWith(DisconnectFromTargetToken, expect.any(Function));
    });

    it('should register IPC handlers with connectionContract', () => {
      registerModule();

      expect(ipcRouter.register).toHaveBeenCalledTimes(1);
      expect(ipcRouter.register).toHaveBeenCalledWith(connectionContract, expect.any(Object));
    });

    it('should set session context provider on usbManager', () => {
      registerModule();

      expect(usbManager.setSessionContextProvider).toHaveBeenCalledTimes(1);
      expect(usbManager.setSessionContextProvider).toHaveBeenCalledWith(expect.any(Function));
    });

    it('should register shot ingestion handler on usbManager data event', () => {
      registerModule();

      expect(usbManager.on).toHaveBeenCalledWith('data', expect.any(Function));
    });

    it('routes authorized recovery sighting through the registered USB callback', async () => {
      const session = buildSession();
      const competition = CompetitionState.create('competition-1', session.id, BR60S.config)
        .startStage()
        .endStage()
        .advanceToNextStage()
        .startNextSeries();
      vi.mocked(competitionRepository.findActive).mockResolvedValue(competition);
      vi.mocked(sessionRepository.findById).mockResolvedValue(session);
      getInterruption.mockReturnValue({ competitionId: competition.id, status: 'SIGHTING' });
      registerModule();
      await usbManager.emit('data', { x: 0, y: 0, score: 100, mode: 'MATCH', timestamp: new Date() });
      expect(getInterruption).toHaveBeenCalledWith(competition.id);
      expect(commandBus.execute).toHaveBeenCalledWith(
        RecordShotToken,
        expect.objectContaining({
          sessionId: session.id,
          mode: Mode.sighting(),
        }),
      );
    });

    it('should register unexpected disconnect handler on usbManager', () => {
      registerModule();

      expect(usbManager.on).toHaveBeenCalledWith('disconnected', expect.any(Function));
    });

    it('should register reconnect recovery handlers on usbManager', () => {
      registerModule();

      expect(usbManager.on).toHaveBeenCalledWith('connected', expect.any(Function));
      expect(usbManager.on).toHaveBeenCalledWith('reconnectFailed', expect.any(Function));
    });

    it('should subscribe to SessionStarted event', () => {
      registerModule();

      expect(eventBus.on).toHaveBeenCalledWith('SessionStarted', expect.any(Function));
    });

    it('should subscribe to ModeSwitched event', () => {
      registerModule();

      expect(eventBus.on).toHaveBeenCalledWith('ModeSwitched', expect.any(Function));
    });

    it('should bootstrap context from persisted active session', async () => {
      registerModule();

      await vi.waitFor(() => expect(sessionRepository.findActive).toHaveBeenCalledTimes(1));
    });

    it('should subscribe to StageAdvanced event', () => {
      registerModule();

      expect(eventBus.on).toHaveBeenCalledWith('StageAdvanced', expect.any(Function));
    });

    it('should subscribe to PhaseChanged event for initial stage start', () => {
      registerModule();

      expect(eventBus.on).toHaveBeenCalledWith('PhaseChanged', expect.any(Function));
    });

    describe('shotReceived IPC signal (via setOnShotDetected)', () => {
      it('should register onShotDetected callback on usbManager', () => {
        registerModule();

        expect(usbManager.setOnShotDetected).toHaveBeenCalledTimes(1);
        expect(usbManager.setOnShotDetected).toHaveBeenCalledWith(expect.any(Function));
      });

      it('should send shotReceived IPC event when callback is invoked', () => {
        registerModule();

        const callback = vi.mocked(usbManager.setOnShotDetected).mock.calls[0]![0];
        callback();

        expect(mockWebContentsSend).toHaveBeenCalledWith(eventsContract.channels.shotReceived, {});
        // The preload bridge drops payloads outside the event schema.
        const [, payload] = mockWebContentsSend.mock.calls.at(-1)!;
        expect(eventsContract.events.shotReceived.schema.safeParse(payload).success).toBe(true);
      });

      it('should not send shotReceived when window is destroyed', () => {
        registerModule();
        mockIsDestroyed.mockReturnValue(true);

        const callback = vi.mocked(usbManager.setOnShotDetected).mock.calls[0]![0];
        callback();

        expect(mockWebContentsSend).not.toHaveBeenCalled();
      });

      it('routes valid data to ingestion without sending the detection IPC twice', async () => {
        registerModule();

        expect(usbManager.hasListener('data')).toBe(true);

        // Shot detection sends the IPC notification before data ingestion.
        await usbManager.emit('data', { x: 0, y: 0, score: 10, timestamp: new Date() });

        expect(mockWebContentsSend).not.toHaveBeenCalled();
      });
    });

    describe('unexpected USB disconnect handling', () => {
      it.each([1, 2])('closes an unregistered retry when history write %i fails', async (index) => {
        registerModule();
        const config = { manufacturer: TargetManufacturer.kohto(), portPath: 'COM4', baudRate: 9600 };
        const loss = Connection.create(config).connect().disconnect();
        const retry = Connection.create(config).connect();
        const save = vi.mocked(connectionRepository.save);
        save.mockImplementation(async () => {
          if (save.mock.calls.length === index) throw new Error('History unavailable');
        });
        usbManager.isCurrentConnection.mockImplementation(
          (id, options) => id === retry.id && !!options?.requireConnected,
        );

        await usbManager.emit('disconnected', loss);
        await usbManager.emit('connected', retry);

        await vi.waitFor(() =>
          expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ type: 'ConnectionLost', aggregateId: loss.id }),
          ),
        );
        expect(usbManager.disconnect).toHaveBeenCalledTimes(1);
        expect(usbManager.sendMode).not.toHaveBeenCalled();
        expect(save.mock.calls).toEqual([[loss], [retry]].slice(0, index));
      });

      it('leaves a newer recovery alone when an earlier history write rejects', async () => {
        registerModule();
        const config = { manufacturer: TargetManufacturer.kohto(), portPath: 'COM4', baudRate: 9600 };
        const original = Connection.create(config).connect();
        const stale = Connection.create(config).connect();
        const current = Connection.create(config).connect();
        let currentId = stale.id;
        usbManager.isCurrentConnection.mockImplementation((id) => id === currentId);
        vi.mocked(connectionRepository.save).mockImplementationOnce(async () => {
          currentId = current.id;
          await usbManager.emit('disconnected', stale.disconnect());
          throw new Error('History unavailable');
        });

        await usbManager.emit('disconnected', original.disconnect());
        await usbManager.emit('connected', stale);
        await vi.waitFor(() => expect(currentId).toBe(current.id));
        await usbManager.emit('connected', current);
        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledTimes(1));
        expect(usbManager.disconnect).not.toHaveBeenCalled();
        expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ type: 'ConnectionEstablished', aggregateId: current.id }),
        );
      });

      it('leaves the latest loss for the live port when a previous reconnect finishes startup late', async () => {
        registerModule();
        const config = {
          manufacturer: TargetManufacturer.kohto(),
          portPath: 'COM4',
          baudRate: 9600,
          deviceId: 'MT201',
        };
        const stale = Connection.create(config).connect();
        const loss = stale.setError('port closed again').disconnect();
        const current = Connection.create(config).connect();
        usbManager.isCurrentConnection.mockImplementation(
          (id, options) => id === current.id && !!options?.requireConnected,
        );

        void usbManager.emit('connected', stale);
        await usbManager.emit('disconnected', loss);
        await usbManager.emit('connected', current);

        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledTimes(1));
        expect(vi.mocked(connectionRepository.save).mock.calls).toEqual([[loss], [current]]);
        expect(eventBus.emit).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'ConnectionEstablished', aggregateId: current.id }),
        );
        expect(eventBus.emit).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: 'ConnectionEstablished', aggregateId: stale.id }),
        );
      });

      it('recovers the exact port that closed before its first history save', async () => {
        registerModule();
        const config = { manufacturer: TargetManufacturer.kohto(), portPath: 'COM4', baudRate: 9600 };
        const previous = Connection.create({ ...config, deviceId: 'MT201' }).connect();
        vi.mocked(connectionRepository.findActive).mockResolvedValue(previous);
        const lost = Connection.create({ ...config, deviceId: 'BPT216' })
          .connect()
          .setError('serial failure')
          .disconnect();
        const replacement = Connection.create({ ...config, deviceId: 'BPT216' }).connect();

        await usbManager.emit('disconnected', lost);
        await usbManager.emit('connected', replacement);

        await vi.waitFor(() => {
          expect(eventBus.emit).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'ConnectionEstablished', aggregateId: replacement.id }),
          );
        });
        expect(vi.mocked(connectionRepository.save).mock.calls).toEqual([[lost], [replacement]]);
        expect(connectionRepository.findActive).not.toHaveBeenCalled();
      });

      it('finalizes pending unexpected disconnect state before a manual reconnect command', async () => {
        registerModule();

        const activeConnection = Connection.create({
          manufacturer: TargetManufacturer.kohto(),
          portPath: '/dev/ttyUSB0',
          baudRate: 9600,
          deviceId: 'MT201',
        }).connect();
        const manuallyReconnectedConnection = Connection.create({
          manufacturer: TargetManufacturer.kohto(),
          portPath: '/dev/ttyUSB1',
          baudRate: 9600,
          deviceId: 'MT201',
        }).connect();

        const connectHandler = vi
          .mocked(commandBus.register)
          .mock.calls.find((call) => call[0] === ConnectToTargetToken)?.[1] as
          | ((input: {
              portName: string;
              manufacturer: TargetManufacturer;
              deviceId?: string;
              baudRate?: number;
            }) => Promise<void>)
          | undefined;

        expect(usbManager.hasListener('disconnected')).toBe(true);
        expect(usbManager.hasListener('connected')).toBe(true);
        expect(connectHandler).toBeDefined();

        vi.mocked(usbManager.connect).mockImplementation(async () => {
          void usbManager.emit('connected', manuallyReconnectedConnection);
          return manuallyReconnectedConnection;
        });

        await usbManager.emit('disconnected', activeConnection.disconnect());

        await connectHandler?.({
          portName: '/dev/ttyUSB1',
          manufacturer: TargetManufacturer.kohto(),
          deviceId: 'MT201',
        });

        expect(connectionRepository.save).toHaveBeenCalledTimes(2);
        expect(connectionRepository.save).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            id: activeConnection.id,
            status: expect.objectContaining({ value: 'DISCONNECTED' }),
          }),
        );
        expect(connectionRepository.save).toHaveBeenNthCalledWith(2, manuallyReconnectedConnection);

        expect(
          vi
            .mocked(eventBus.emit)
            .mock.calls.filter(
              ([event]) =>
                event && typeof event === 'object' && 'type' in event && event.type === 'ConnectionEstablished',
            ),
        ).toHaveLength(1);
      });

      it('persists disconnected state and emits ConnectionLost only after reconnect failure', async () => {
        registerModule();

        const activeConnection = Connection.create({
          manufacturer: TargetManufacturer.kohto(),
          portPath: '/dev/ttyUSB0',
          baudRate: 9600,
          deviceId: 'MT201',
        }).connect();

        expect(usbManager.hasListener('disconnected')).toBe(true);
        expect(usbManager.hasListener('reconnectFailed')).toBe(true);
        await usbManager.emit('disconnected', activeConnection.disconnect());

        expect(connectionRepository.save).not.toHaveBeenCalled();
        expect(eventBus.emit).not.toHaveBeenCalled();

        void usbManager.emit('reconnectFailed', { attempts: 3, lastError: new Error('Reconnect failed') });

        await vi.waitFor(() => {
          expect(eventBus.emit).toHaveBeenCalledWith(
            expect.objectContaining({
              type: 'ConnectionLost',
              aggregateId: activeConnection.id,
              reason: 'USB device disconnected unexpectedly',
            }),
          );
        });

        expect(connectionRepository.save).toHaveBeenCalledBefore(vi.mocked(eventBus.emit));
        expect(connectionRepository.save).toHaveBeenCalledWith(
          expect.objectContaining({
            id: activeConnection.id,
            status: expect.objectContaining({ value: 'DISCONNECTED' }),
          }),
        );
      });

      it('persists recovered connection and re-emits ConnectionEstablished after automatic reconnect', async () => {
        registerModule();

        const activeConnection = Connection.create({
          manufacturer: TargetManufacturer.kohto(),
          portPath: '/dev/ttyUSB0',
          baudRate: 9600,
          deviceId: 'MT201',
        }).connect();
        const reconnectedConnection = Connection.create({
          manufacturer: TargetManufacturer.kohto(),
          portPath: '/dev/ttyUSB1',
          baudRate: 9600,
          deviceId: 'MT201',
        }).connect();

        expect(usbManager.hasListener('disconnected')).toBe(true);
        expect(usbManager.hasListener('connected')).toBe(true);
        await usbManager.emit('disconnected', activeConnection.disconnect());
        void usbManager.emit('connected', reconnectedConnection);

        await vi.waitFor(() => {
          expect(connectionRepository.save).toHaveBeenCalledWith(
            expect.objectContaining({
              id: activeConnection.id,
              status: expect.objectContaining({ value: 'DISCONNECTED' }),
            }),
          );
          expect(connectionRepository.save).toHaveBeenCalledWith(reconnectedConnection);
        });

        expect(eventBus.emit).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'ConnectionEstablished',
            aggregateId: reconnectedConnection.id,
            portPath: '/dev/ttyUSB1',
          }),
        );
      });

      it.each(['ModeSwitched', 'AthleteTargetModeChanged'] as const)(
        'restores the cached mode after automatic reconnect (%s)',
        async (eventType) => {
          registerModule();

          (eventBus.emit as Mock)({
            type: 'SessionStarted',
            aggregateId: 'session-1',
            discipline: { value: 'AIR_RIFLE_10M' },
            timestamp: Date.now(),
          });
          (eventBus.emit as Mock)({
            type: eventType,
            aggregateId: 'session-1',
            previousMode: Mode.sighting(),
            newMode: Mode.match(),
            timestamp: Date.now(),
          });
          expect(usbManager.sendMode).toHaveBeenCalledWith(Mode.match());
          vi.mocked(usbManager.sendMode).mockClear();

          const activeConnection = Connection.create({
            manufacturer: TargetManufacturer.kohto(),
            portPath: '/dev/ttyUSB0',
            baudRate: 9600,
            deviceId: 'MT201',
          }).connect();
          const reconnectedConnection = Connection.create({
            manufacturer: TargetManufacturer.kohto(),
            portPath: '/dev/ttyUSB1',
            baudRate: 9600,
            deviceId: 'MT201',
          }).connect();

          await usbManager.emit('disconnected', activeConnection.disconnect());
          void usbManager.emit('connected', reconnectedConnection);

          await vi.waitFor(() => {
            expect(usbManager.sendMode).toHaveBeenCalledWith(Mode.match());
          });
        },
      );

      it.each(['failed lookup', 'replacement during lookup'] as const)(
        'still records the recovered port after a rejected manual disconnect (%s)',
        async (reason) => {
          registerModule();
          const config = { manufacturer: TargetManufacturer.kohto(), portPath: 'COM4', baudRate: 9600 };
          const active = Connection.create(config).connect();
          const loss = active.disconnect();
          const replacement = Connection.create(config).connect();
          let currentId = active.id;
          usbManager.isCurrentConnection.mockImplementation((id) => id === currentId);
          vi.mocked(connectionRepository.findById).mockImplementation(async () => {
            if (reason === 'failed lookup') throw new Error('History unavailable');
            currentId = replacement.id;
            return active;
          });
          const disconnect = vi
            .mocked(commandBus.register)
            .mock.calls.find(([token]) => token === DisconnectFromTargetToken)?.[1] as (input: {
            connectionId: string;
          }) => Promise<void>;

          await usbManager.emit('disconnected', loss);
          await expect(disconnect({ connectionId: active.id })).rejects.toThrow(
            reason === 'failed lookup' ? 'History unavailable' : 'Connection not found',
          );
          expect(usbManager.disconnect).not.toHaveBeenCalled();
          currentId = replacement.id;
          await usbManager.emit('connected', replacement);
          await vi.waitFor(() =>
            expect(vi.mocked(connectionRepository.save).mock.calls).toEqual([[loss], [replacement]]),
          );
          expect(eventBus.emit).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'ConnectionEstablished', aggregateId: replacement.id }),
          );
        },
      );

      it('keeps a pending loss when a stale disconnect names a connection in the history', async () => {
        registerModule();
        const params = { manufacturer: TargetManufacturer.kohto(), portPath: '/dev/ttyUSB0', baudRate: 9600 };
        const active = Connection.create(params).connect();
        const previous = Connection.create(params).connect();
        vi.mocked(connectionRepository.findById).mockResolvedValue(previous);
        usbManager.isCurrentConnection.mockImplementation((id) => id === active.id);
        const disconnect = vi
          .mocked(commandBus.register)
          .mock.calls.find(([token]) => token === DisconnectFromTargetToken)?.[1] as (input: {
          connectionId: string;
        }) => Promise<void>;

        await usbManager.emit('disconnected', active.disconnect());
        await expect(disconnect({ connectionId: previous.id })).rejects.toThrow('Connection not found');
        expect(usbManager.disconnect).not.toHaveBeenCalled();
        await usbManager.emit('reconnectFailed', { attempts: 3, lastError: new Error('Reconnect failed') });
        await vi.waitFor(() =>
          expect(eventBus.emit).toHaveBeenCalledWith(
            expect.objectContaining({
              type: 'ConnectionLost',
              aggregateId: active.id,
              reason: 'USB device disconnected unexpectedly',
            }),
          ),
        );
      });

      it('does not emit an unexpected ConnectionLost after the user manually disconnects during reconnect recovery', async () => {
        registerModule();

        const activeConnection = Connection.create({
          manufacturer: TargetManufacturer.kohto(),
          portPath: '/dev/ttyUSB0',
          baudRate: 9600,
          deviceId: 'MT201',
        }).connect();
        vi.mocked(connectionRepository.findById).mockResolvedValue(activeConnection);

        const disconnectHandler = vi
          .mocked(commandBus.register)
          .mock.calls.find((call) => call[0] === DisconnectFromTargetToken)?.[1] as
          ((input: { connectionId: string }) => Promise<void>) | undefined;

        expect(usbManager.hasListener('disconnected')).toBe(true);
        expect(usbManager.hasListener('reconnectFailed')).toBe(true);
        expect(disconnectHandler).toBeDefined();

        await usbManager.emit('disconnected', activeConnection.disconnect());

        await disconnectHandler?.({ connectionId: activeConnection.id });
        void usbManager.emit('reconnectFailed', { attempts: 3, lastError: new Error('Reconnect failed') });

        await new Promise((resolve) => setTimeout(resolve, 0));

        const connectionLostReasons = vi
          .mocked(eventBus.emit)
          .mock.calls.filter(
            ([event]) => event && typeof event === 'object' && 'type' in event && event.type === 'ConnectionLost',
          )
          .map(([event]) => (event as { reason: string }).reason);

        expect(connectionRepository.save).toHaveBeenCalledTimes(1);
        expect(connectionLostReasons).toEqual(['User requested disconnection']);
      });

      it('emits ConnectionLost before surfacing a failed manual reconnect after an unexpected disconnect', async () => {
        registerModule();

        const activeConnection = Connection.create({
          manufacturer: TargetManufacturer.kohto(),
          portPath: '/dev/ttyUSB0',
          baudRate: 9600,
          deviceId: 'MT201',
        }).connect();
        vi.mocked(usbManager.connect).mockRejectedValue(new Error('Manual reconnect failed'));

        const connectHandler = vi
          .mocked(commandBus.register)
          .mock.calls.find((call) => call[0] === ConnectToTargetToken)?.[1] as
          | ((input: {
              portName: string;
              manufacturer: TargetManufacturer;
              deviceId?: string;
              baudRate?: number;
            }) => Promise<void>)
          | undefined;

        expect(usbManager.hasListener('disconnected')).toBe(true);
        expect(connectHandler).toBeDefined();

        await usbManager.emit('disconnected', activeConnection.disconnect());

        await expect(
          connectHandler?.({
            portName: '/dev/ttyUSB1',
            manufacturer: TargetManufacturer.kohto(),
            deviceId: 'MT201',
          }),
        ).rejects.toThrow('Manual reconnect failed');

        const connectionLostEvents = vi
          .mocked(eventBus.emit)
          .mock.calls.filter(
            ([event]) => event && typeof event === 'object' && 'type' in event && event.type === 'ConnectionLost',
          );

        expect(connectionRepository.save).toHaveBeenCalledWith(
          expect.objectContaining({
            id: activeConnection.id,
            status: expect.objectContaining({ value: 'DISCONNECTED' }),
          }),
        );
        expect(connectionLostEvents).toEqual([
          [
            expect.objectContaining({
              type: 'ConnectionLost',
              aggregateId: activeConnection.id,
              reason: 'USB device disconnected unexpectedly',
            }),
          ],
        ]);
      });
    });

    it('synchronizes observed mode at StageAdvanced and sends only changed shot/progress modes', async () => {
      let session = buildSession({ discipline: Discipline.rifle50m() });
      let competition = CompetitionState.reconstruct({ ...athleteCompetition(), sessionId: session.id });
      const context = {
        competitionId: competition.id,
        stageIndex: competition.currentStageIndex,
        seriesIndex: competition.currentSeriesIndex,
        athleteModeObserved: true as const,
      };
      session = session.recordShot(null, new Score(100), new Date(), undefined, false, Mode.sighting(), {
        competitionContext: context,
      });
      vi.mocked(competitionRepository.findActive).mockImplementation(async () => competition);
      vi.mocked(sessionRepository.findById).mockImplementation(async () => session);
      registerModule();
      const provider = vi.mocked(usbManager.setSessionContextProvider).mock.calls[0]![0];
      await vi.waitFor(() => expect(provider().mode.value).toBe('SIGHTING'));
      expect(usbManager.sendMode).not.toHaveBeenCalled();
      eventBus.emit({
        type: 'StageAdvanced',
        timestamp: Date.now(),
        aggregateId: competition.id,
        previousStageIndex: 0,
        newStageIndex: 1,
        stageName: 'Match',
        scored: true,
      });
      await vi.waitFor(() => expect(sessionRepository.findById).toHaveBeenCalledTimes(2));
      expect(usbManager.sendMode).toHaveBeenCalledExactlyOnceWith(Mode.sighting());
      eventBus.emit({
        type: 'ShotRecorded',
        timestamp: Date.now(),
        aggregateId: session.id,
        shot: session.allShots.at(-1)!,
        scoringMode: 'DECIMAL',
      });
      await vi.waitFor(() => expect(sessionRepository.findById).toHaveBeenCalledTimes(3));
      expect(usbManager.sendMode).toHaveBeenCalledExactlyOnceWith(Mode.sighting());
      session = session.recordShot(null, new Score(100), new Date(), undefined, false, Mode.match(), {
        competitionContext: context,
      });
      competition = competition.recordShotInSeries();
      eventBus.emit({
        type: 'CompetitionProgressChanged',
        timestamp: Date.now(),
        aggregateId: competition.id,
        stageIndex: competition.currentStageIndex,
        seriesIndex: competition.currentSeriesIndex,
        shotCount: 1,
      });
      await vi.waitFor(() => expect(provider().mode.value).toBe('MATCH'));
      expect(vi.mocked(usbManager.sendMode).mock.calls.map(([mode]) => mode.value)).toEqual(['SIGHTING', 'MATCH']);
    });

    it('sends Sighting at the automatic Final Standing changeover, without resending unchanged progress', async () => {
      let session = buildSession({ discipline: Discipline.rifle50m() });
      let competition = athleteCompetition(R3P_FINAL).withSessionId(session.id);
      for (let i = 0; i < 8; i++) competition = competition.recordShotInSeries();
      expect(competition.currentSeriesConfig).toMatchObject({ position: 'PRONE', targetModeControl: 'ATHLETE' });
      vi.mocked(competitionRepository.findActive).mockImplementation(async () => competition);
      vi.mocked(competitionRepository.save).mockImplementation(async (state) => {
        competition = state;
      });
      vi.mocked(sessionRepository.findById).mockImplementation(async () => session);
      registerModule();
      const provider = vi.mocked(usbManager.setSessionContextProvider).mock.calls[0]![0];
      await vi.waitFor(() => expect(provider().mode.value).toBe('MATCH'));
      const recordProgress = createShotRecordedHandler({ competitionRepository, eventBus });
      const fire = async () => {
        session = session.recordShot(null, new Score(100), new Date(), undefined, false, Mode.match(), {
          competitionContext: {
            competitionId: competition.id,
            stageIndex: competition.currentStageIndex,
            seriesIndex: competition.currentSeriesIndex,
            athleteModeObserved: true,
          },
        });
        const event = {
          type: 'ShotRecorded' as const,
          aggregateId: session.id,
          timestamp: Date.now(),
          shot: session.allShots.at(-1)!,
          scoringMode: 'DECIMAL' as const,
        };
        eventBus.emit(event);
        await recordProgress(event);
      };

      await fire();
      await vi.waitFor(() => expect(sessionRepository.findById).toHaveBeenCalledTimes(2));
      expect(competition.seriesShotCount).toBe(9);
      expect(usbManager.sendMode).not.toHaveBeenCalled();
      await fire();
      await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledExactlyOnceWith(Mode.sighting()));
      expect(competition.currentSeriesConfig).toMatchObject({
        position: 'STANDING',
        purpose: 'POSITION_CHANGE_AND_SIGHTING',
        targetModeControl: 'ATHLETE',
      });
      expect(provider().mode.value).toBe('SIGHTING');
      eventBus.emit({
        type: 'CompetitionProgressChanged',
        timestamp: Date.now(),
        aggregateId: competition.id,
        stageIndex: competition.currentStageIndex,
        seriesIndex: competition.currentSeriesIndex,
        shotCount: 0,
      });
      eventBus.emit({
        type: 'CompetitionProgressChanged',
        timestamp: Date.now(),
        aggregateId: competition.id,
        stageIndex: competition.currentStageIndex,
        seriesIndex: competition.currentSeriesIndex,
        shotCount: 0,
      });
      await vi.waitFor(() => expect(sessionRepository.findById).toHaveBeenCalledTimes(5));
      expect(usbManager.sendMode).toHaveBeenCalledExactlyOnceWith(Mode.sighting());
    });

    describe('StageAdvanced listener', () => {
      it('sends the persisted scored-stage mode after StageAdvanced', async () => {
        await registerWithStage(false);
        persistStage(true);

        (eventBus.emit as Mock)({
          type: 'StageAdvanced',
          aggregateId: 'comp-1',
          previousStageIndex: 0,
          newStageIndex: 1,
          stageName: 'Match',
          scored: true,
          timestamp: Date.now(),
        });

        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledWith(Mode.match()));
      });

      it('sends the persisted unscored-stage mode after StageAdvanced', async () => {
        await registerWithStage(true);
        persistStage(false);

        (eventBus.emit as Mock)({
          type: 'StageAdvanced',
          aggregateId: 'comp-1',
          previousStageIndex: 0,
          newStageIndex: 1,
          stageName: 'Sighting',
          scored: false,
          timestamp: Date.now(),
        });

        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledWith(Mode.sighting()));
      });

      it('should not propagate errors when sendMode fails', async () => {
        vi.mocked(usbManager.sendMode).mockRejectedValue(new Error('USB write failed'));
        await registerWithStage(false);
        persistStage(true);

        (eventBus.emit as Mock)({
          type: 'StageAdvanced',
          aggregateId: 'comp-1',
          previousStageIndex: 0,
          newStageIndex: 1,
          stageName: 'Match',
          scored: true,
          timestamp: Date.now(),
        });

        await vi.waitFor(() => {
          expect(usbManager.sendMode).toHaveBeenCalled();
        });
      });
    });

    describe('PhaseChanged listener (initial stage start)', () => {
      it('resynchronizes Sighting after a Preparation restart rotates the session and changes only the cache', async () => {
        const persisted = persistStage(true);
        let competition = persisted.competition;
        const sessions = new Map([[persisted.session.id, persisted.session]]);
        vi.mocked(sessionRepository.findById).mockImplementation(async (id) => sessions.get(id) ?? null);
        vi.mocked(sessionRepository.save).mockImplementation(async (session) => {
          sessions.set(session.id, session);
        });
        vi.mocked(competitionRepository.findActive).mockImplementation(async () => competition);
        vi.mocked(competitionRepository.findById).mockImplementation(async () => competition);
        vi.mocked(competitionRepository.save).mockImplementation(async (state) => {
          competition = state;
        });
        let deviceMode = Mode.match();
        vi.mocked(usbManager.sendMode).mockImplementation(async (mode) => {
          deviceMode = mode;
        });
        registerModule();
        const provider = vi.mocked(usbManager.setSessionContextProvider).mock.calls[0]![0];
        await vi.waitFor(() => expect(provider().mode.value).toBe('MATCH'));
        const startStage = createStartStageHandler(
          competitionRepository,
          new SessionLifecycleService(sessionRepository, eventBus),
          eventBus,
        );

        const restarted = await startStage({ competitionId: competition.id });
        await vi.waitFor(() => expect(sessionRepository.findById).toHaveBeenCalledTimes(3));
        expect(restarted.sessionId).not.toBe(persisted.session.id);
        expect(competition.phase).toBe('IDLE');
        expect(eventBus.emit).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'SessionStarted',
            aggregateId: restarted.sessionId,
          }),
        );
        expect(provider().mode.value).toBe('SIGHTING');
        expect(deviceMode.value).toBe('MATCH');
        expect(usbManager.sendMode).not.toHaveBeenCalled();

        await startStage({ competitionId: competition.id });
        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledExactlyOnceWith(Mode.sighting()));
        expect(deviceMode.value).toBe('SIGHTING');
        expect(provider().mode.value).toBe('SIGHTING');
        expect(competition.phase).toBe('ACTIVE');
        expect(competition.currentStageIndex).toBe(0);
        expect(competition.sessionId).toBe(restarted.sessionId);
      });

      it('sends the persisted scored-stage mode on initial start', async () => {
        await registerWithStage(false);
        persistStage(true);

        (eventBus.emit as Mock)({
          type: 'PhaseChanged',
          aggregateId: 'comp-1',
          previousPhase: 'IDLE',
          newPhase: 'ACTIVE',
          stageIndex: 0,
          seriesIndex: 0,
          stageName: 'Match',
          scored: true,
          timestamp: Date.now(),
        });

        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledWith(Mode.match()));
      });

      it('sends the persisted unscored-stage mode on initial start', async () => {
        await registerWithStage(true);
        persistStage(false);

        (eventBus.emit as Mock)({
          type: 'PhaseChanged',
          aggregateId: 'comp-1',
          previousPhase: 'IDLE',
          newPhase: 'ACTIVE',
          stageIndex: 0,
          seriesIndex: 0,
          stageName: 'Sighting',
          scored: false,
          timestamp: Date.now(),
        });

        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledWith(Mode.sighting()));
      });

      it('does not resend an unchanged mode on a noninitial phase event', async () => {
        await registerWithStage(true);

        (eventBus.emit as Mock)({
          type: 'PhaseChanged',
          aggregateId: 'comp-1',
          previousPhase: 'SERIES_COMPLETE',
          newPhase: 'ACTIVE',
          stageIndex: 0,
          seriesIndex: 0,
          stageName: 'Match',
          scored: true,
          timestamp: Date.now(),
        });

        await vi.waitFor(() => expect(sessionRepository.findById).toHaveBeenCalledTimes(2));
        expect(usbManager.sendMode).not.toHaveBeenCalled();
      });

      it('does not resend an unchanged mode on a non-ACTIVE phase event', async () => {
        await registerWithStage(true);

        (eventBus.emit as Mock)({
          type: 'PhaseChanged',
          aggregateId: 'comp-1',
          previousPhase: 'IDLE',
          newPhase: 'FINISHED',
          stageIndex: 0,
          seriesIndex: 0,
          stageName: 'Match',
          scored: true,
          timestamp: Date.now(),
        });

        await vi.waitFor(() => expect(sessionRepository.findById).toHaveBeenCalledTimes(2));
        expect(usbManager.sendMode).not.toHaveBeenCalled();
      });

      it('should not propagate errors when sendMode fails', async () => {
        vi.mocked(usbManager.sendMode).mockRejectedValue(new Error('USB write failed'));
        await registerWithStage(false);
        persistStage(true);

        (eventBus.emit as Mock)({
          type: 'PhaseChanged',
          aggregateId: 'comp-1',
          previousPhase: 'IDLE',
          newPhase: 'ACTIVE',
          stageIndex: 0,
          seriesIndex: 0,
          stageName: 'Match',
          scored: true,
          timestamp: Date.now(),
        });

        await vi.waitFor(() => {
          expect(usbManager.sendMode).toHaveBeenCalled();
        });
      });
    });

    describe('mode refresh ordering', () => {
      function deferSessionRead() {
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        const read = vi.mocked(sessionRepository.findById).getMockImplementation();
        vi.mocked(sessionRepository.findById).mockImplementationOnce(async (id) => {
          await released;
          return read ? read(id) : null;
        });
        return release;
      }

      function emitStageAdvanced() {
        (eventBus.emit as Mock)({
          type: 'StageAdvanced',
          aggregateId: 'competition-1',
          previousStageIndex: 0,
          newStageIndex: 1,
          stageName: 'Match',
          scored: true,
          timestamp: Date.now(),
        });
      }

      it('sends a direct mode event at once while a refresh is pending, and the stale refresh sends nothing', async () => {
        await registerWithStage(false);
        const { session } = persistStage(true);
        vi.mocked(sessionRepository.findById).mockImplementation(async () => session);
        const release = deferSessionRead();

        emitStageAdvanced();
        await vi.waitFor(() => expect(sessionRepository.findById).toHaveBeenCalledTimes(2));
        (eventBus.emit as Mock)({
          type: 'ModeSwitched',
          aggregateId: session.id,
          previousMode: Mode.sighting(),
          newMode: Mode.sighting(),
          timestamp: Date.now(),
        });
        expect(vi.mocked(usbManager.sendMode).mock.calls.map(([mode]) => mode.value)).toEqual(['SIGHTING']);

        release();
        emitStageAdvanced();
        await vi.waitFor(() => expect(sessionRepository.findById).toHaveBeenCalledTimes(3));
        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledTimes(2));
        expect(vi.mocked(usbManager.sendMode).mock.calls.map(([mode]) => mode.value)).toEqual(['SIGHTING', 'MATCH']);
      });

      it('keeps refreshing after a failed refresh', async () => {
        await registerWithStage(false);
        const { session } = persistStage(true);
        vi.mocked(sessionRepository.findById).mockImplementation(async () => session);
        vi.mocked(sessionRepository.findById).mockRejectedValueOnce(new Error('read failed'));

        emitStageAdvanced();
        emitStageAdvanced();

        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledExactlyOnceWith(Mode.match()));
        expect(sessionRepository.findById).toHaveBeenCalledTimes(3);
      });

      it('restores the device mode after an automatic reconnect only once a pending refresh settles', async () => {
        await registerWithStage(false);
        const { session } = persistStage(true);
        vi.mocked(sessionRepository.findById).mockImplementation(async () => session);
        const release = deferSessionRead();
        const activeConnection = Connection.create({
          manufacturer: TargetManufacturer.kohto(),
          portPath: '/dev/ttyUSB0',
          baudRate: 9600,
          deviceId: 'MT201',
        }).connect();

        emitStageAdvanced();
        await usbManager.emit('disconnected', activeConnection.disconnect());
        void usbManager.emit('connected', activeConnection);
        await vi.waitFor(() =>
          expect(eventBus.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'ConnectionEstablished' })),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(usbManager.sendMode).not.toHaveBeenCalled();

        release();

        await vi.waitFor(() => expect(usbManager.sendMode).toHaveBeenCalledTimes(2));
        expect(vi.mocked(usbManager.sendMode).mock.calls.map(([mode]) => mode.value)).toEqual(['MATCH', 'MATCH']);
      });

      it.each(['ERROR', 'unreadable'])(
        'closes a USB retry when the saved run cannot be restored after reconnecting (%s)',
        async (result) => {
          registerModule(false, () => {
            if (result === 'unreadable') throw new Error('Saved run unavailable');
            return result;
          });
          const config = { manufacturer: TargetManufacturer.kohto(), portPath: 'COM4', baudRate: 9600 };
          const loss = Connection.create(config).connect().disconnect();
          const retry = Connection.create(config).connect();

          await usbManager.emit('disconnected', loss);
          // A successful serial handshake will not be followed by reconnectFailed.
          await usbManager.emit('connected', retry);

          await vi.waitFor(() =>
            expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith(
              expect.objectContaining({
                type: 'ConnectionLost',
                aggregateId: loss.id,
                reason: 'USB device disconnected unexpectedly',
              }),
            ),
          );
          expect(connectionRepository.save).toHaveBeenCalledExactlyOnceWith(loss);
          expect(usbManager.disconnect).toHaveBeenCalledTimes(1);
          expect(usbManager.sendMode).not.toHaveBeenCalled();
        },
      );
    });
  });
});
