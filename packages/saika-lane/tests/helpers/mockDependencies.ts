// SPDX-License-Identifier: Apache-2.0
import type { Contract, ProcedureMap } from '@sasakiuri/saika-ipc';
import { vi } from 'vitest';

import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { ShotRoutingDeps } from '@/main/modules/connection/application/ShotRoutingService';
import type { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import type {
  IUSBConnectionManager,
  USBConnectionEvents,
} from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { PrintWindowService } from '@/main/modules/report/infra/PrintWindowService';
import type { ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { IAppSettingsStore } from '@/main/modules/settings/application/IAppSettingsStore';
import type { IShotObservationRepository } from '@/main/modules/shot-observation/domain/IShotObservationRepository';
import type { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import { TypedEventBus, type IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { IpcRouter, LaneHandlers } from '@/main/shared-infra/ipc/IpcRouter';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';
import { AppSettingsSchema, type MqttSettings } from '@/shared/ipc/contracts';

export function createMockCommandBus(): CommandBus {
  return {
    register: vi.fn(),
    execute: vi.fn(),
    use: vi.fn(),
  } as unknown as CommandBus;
}

export function createMockQueryBus(): QueryBus {
  return {
    register: vi.fn(),
    execute: vi.fn(),
    use: vi.fn(),
  } as unknown as QueryBus;
}

export function createMockEventBus(): IEventBus {
  const bus = new TypedEventBus();
  vi.spyOn(bus, 'on');
  vi.spyOn(bus, 'emit');
  return bus;
}

export function createMockIpcRouter(): IpcRouter {
  return {
    register: vi.fn(),
  } as unknown as IpcRouter;
}

/** Recover the registration by its contract identity, independent of module registration order. */
export function registeredHandlers<C extends Contract<string, ProcedureMap>>(
  router: IpcRouter,
  contract: C,
): LaneHandlers<C> {
  const calls = vi.mocked(router.register).mock.calls.filter(([registered]) => registered === contract);
  if (calls.length !== 1) throw new Error(`Expected one registration for ${contract.namespace}, got ${calls.length}`);
  return calls[0]![1] as LaneHandlers<C>;
}

function mqttListeners<Args extends unknown[]>() {
  const handlers = new Set<(...args: Args) => void>();
  return {
    on: vi.fn((handler: (...args: Args) => void) => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    }),
    emit(...args: Args) {
      for (const handler of handlers) handler(...args);
    },
  };
}

export function createMockMqttClient() {
  const connect = mqttListeners<[]>();
  const disconnect = mqttListeners<[]>();
  const message = mqttListeners<Parameters<Parameters<IMqttClientService['onMessage']>[0]>>();
  const client = {
    connectionScope: Symbol(),
    connect: vi.fn<IMqttClientService['connect']>().mockResolvedValue(undefined),
    disconnect: vi.fn<IMqttClientService['disconnect']>().mockResolvedValue(undefined),
    publish: vi.fn<IMqttClientService['publish']>().mockResolvedValue(undefined),
    subscribe: vi.fn<IMqttClientService['subscribe']>().mockResolvedValue(undefined),
    unsubscribe: vi.fn<IMqttClientService['unsubscribe']>().mockResolvedValue(undefined),
    setWill: vi.fn<IMqttClientService['setWill']>(),
    clearWill: vi.fn<IMqttClientService['clearWill']>(),
    onMessage: message.on,
    onConnect: connect.on,
    onDisconnect: disconnect.on,
    isConnected: vi.fn<IMqttClientService['isConnected']>().mockReturnValue(true),
  } satisfies IMqttClientService;
  return { ...client, emitMessage: message.emit, emitConnect: connect.emit, emitDisconnect: disconnect.emit };
}

export function createMockSessionRepository(reads: 'empty' | 'unconfigured' = 'empty'): ISessionRepository {
  return {
    save: vi.fn(),
    saveShot: vi.fn(),
    saveReset: vi.fn(),
    readResetEpoch: vi.fn().mockResolvedValue(null),
    findById: reads === 'empty' ? vi.fn().mockResolvedValue(null) : vi.fn(),
    findAll: reads === 'empty' ? vi.fn().mockResolvedValue([]) : vi.fn(),
    delete: vi.fn(),
    findActive: reads === 'empty' ? vi.fn().mockResolvedValue(null) : vi.fn(),
  };
}

export function createMockShotObservationRepository(): IShotObservationRepository {
  return {
    append: vi.fn().mockResolvedValue(undefined),
    appendOutcome: vi.fn().mockResolvedValue(undefined),
    appendOutcomeWithEvidence: vi.fn().mockResolvedValue(undefined),
    findById: vi.fn().mockResolvedValue(null),
    findOutcomes: vi.fn().mockResolvedValue([]),
    findBySessionAndOutcome: vi.fn().mockResolvedValue([]),
  };
}

/** Shot routing readers of a Lane without an interruption, safety stop, open shoot-off window or timed target. */
export function createIdleShotRoutingReaders(): Pick<
  ShotRoutingDeps,
  'interruptionReader' | 'safetyStopReader' | 'shootOffReader' | 'timedTargetReader'
> {
  return {
    interruptionReader: { get: () => null },
    safetyStopReader: { isStopped: () => false, getState: () => null },
    shootOffReader: { canAcceptShot: () => false, getState: () => null },
    timedTargetReader: {
      tryAcceptShot: vi.fn(() => {
        throw new Error('No timed-target sequence is running');
      }),
    },
  };
}

/** A safety latch, with stop ID `stop-1`, that stays clear until the test raises it. */
export function createSafetyLatch(): {
  control: Pick<ILaneSafetyStopControl, 'isStopped' | 'getState'>;
  raise: () => void;
} {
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

export function createMockConnectionRepository(reads: 'empty' | 'unconfigured' = 'empty'): IConnectionRepository {
  return {
    save: vi.fn(),
    findById: reads === 'empty' ? vi.fn().mockResolvedValue(null) : vi.fn(),
    findAll: reads === 'empty' ? vi.fn().mockResolvedValue([]) : vi.fn(),
    delete: vi.fn(),
    findActive: reads === 'empty' ? vi.fn().mockResolvedValue(null) : vi.fn(),
    findHistory: reads === 'empty' ? vi.fn().mockResolvedValue([]) : vi.fn(),
  };
}

export function createMockCompetitionRepository(reads: 'empty' | 'unconfigured' = 'empty'): ICompetitionRepository {
  return {
    save: vi.fn(),
    findById: reads === 'empty' ? vi.fn().mockResolvedValue(null) : vi.fn(),
    findBySessionId: reads === 'empty' ? vi.fn().mockResolvedValue(null) : vi.fn(),
    findActive: reads === 'empty' ? vi.fn().mockResolvedValue(null) : vi.fn(),
    delete: vi.fn(),
  };
}

type UsbEvent = keyof USBConnectionEvents;
type UsbListeners = { [E in UsbEvent]: Set<(data: USBConnectionEvents[E]) => void> };

export function createMockUSBManager(reads: 'empty' | 'unconfigured' = 'empty') {
  const listeners: UsbListeners = {
    connected: new Set(),
    disconnected: new Set(),
    data: new Set(),
    error: new Set(),
    reconnectFailed: new Set(),
  };
  const manager = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    reconnect: vi.fn(),
    getStatus: vi.fn(),
    isCurrentConnection: vi.fn<IUSBConnectionManager['isCurrentConnection']>().mockReturnValue(true),
    listPorts: reads === 'empty' ? vi.fn().mockResolvedValue([]) : vi.fn(),
    on<E extends UsbEvent>(event: E, listener: (data: USBConnectionEvents[E]) => void) {
      const current = listeners[event];
      current.add(listener);
      return () => {
        current.delete(listener);
      };
    },
    setSessionContextProvider: vi.fn<IUSBConnectionManager['setSessionContextProvider']>(),
    setOnShotDetected: vi.fn<IUSBConnectionManager['setOnShotDetected']>(),
    sendMode: vi.fn<IUSBConnectionManager['sendMode']>().mockResolvedValue(undefined),
  } satisfies IUSBConnectionManager;
  vi.spyOn(manager, 'on');
  return {
    ...manager,
    hasListener(event: UsbEvent) {
      return listeners[event].size > 0;
    },
    // Invoke the listeners synchronously like the USB driver. Tests can also wait for ingestion.
    async emit<E extends UsbEvent>(event: E, data: USBConnectionEvents[E]): Promise<void> {
      await Promise.all([...listeners[event]].map((listener) => listener(data)));
    },
  };
}

/** An in-memory storage, optionally holding `entries` already. */
export function createMockStorage(entries: Record<string, unknown> = {}): ILocalStorage {
  const store = new Map<string, unknown>(Object.entries(entries));

  return {
    get: vi.fn((key: string) => store.get(key)),
    set: vi.fn((key: string, value: unknown) => {
      store.set(key, value);
    }),
    setMany: vi.fn((entries: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(entries)) {
        store.set(key, value);
      }
    }),
    has: vi.fn((key: string) => store.has(key)),
    delete: vi.fn((key: string) => {
      store.delete(key);
    }),
    getAll: vi.fn(() => Object.fromEntries(store)),
    clear: vi.fn(() => {
      store.clear();
    }),
  } as unknown as ILocalStorage;
}

export function createMockSettingsStore(): IAppSettingsStore {
  const settings = AppSettingsSchema.parse({
    connection: {},
    userPreferences: {},
    mqtt: { laneId: '550e8400-e29b-41d4-a716-446655440000' },
  });
  // Only MQTT startup uses this spy as state. Settings round trips use AppSettingsStore.
  return {
    getAll: vi.fn(() => settings),
    replaceAll: vi.fn(() => settings),
    getConnectionSettings: vi.fn(() => null),
    saveConnectionSettings: vi.fn(() => settings),
    getUserPreferences: vi.fn(() => ({})),
    saveUserPreferences: vi.fn(() => settings),
    getMqttSettings: vi.fn(() => settings.mqtt),
    saveMqttSettings: vi.fn((mqtt: MqttSettings) => {
      settings.mqtt = mqtt;
      return settings;
    }),
    getFilePath: vi.fn(() => '/tmp/settings.json'),
  };
}

export function createMockPrintWindowService(): PrintWindowService {
  return {
    open: vi.fn(),
  } as unknown as PrintWindowService;
}

export function createMockTimerService(): ICompetitionTimer {
  return {
    start: vi.fn(),
    startAt: vi.fn().mockResolvedValue(undefined),
    isStageTimerRunning: vi.fn().mockReturnValue(false),
    stop: vi.fn(),
    dispose: vi.fn(),
    pause: vi.fn(),
    resumeAt: vi.fn().mockResolvedValue(undefined),
    expire: vi.fn().mockResolvedValue(undefined),
    sample: vi.fn().mockReturnValue(null),
  };
}

export function createMockAdapterRegistry(): AdapterRegistry {
  const adapters = new Map<string, unknown>();

  return {
    registerAdapter: vi.fn((id: string, adapter: unknown) => {
      adapters.set(id, adapter);
    }),
    removeAdapter: vi.fn(),
    hasAdapter: vi.fn((id: string) => adapters.has(id)),
    getAdapterCount: vi.fn(() => adapters.size),
    getAdapter: vi.fn((id: string) => adapters.get(id)),
    registerDeviceAdapter: vi.fn(),
    getAdapterByDeviceId: vi.fn(),
    getRegisteredManufacturerIds: vi.fn(() => Array.from(adapters.keys())),
    getRegisteredDeviceIds: vi.fn(() => []),
  } as unknown as AdapterRegistry;
}

export function createMockStartup() {
  return {
    isReady: () => true,
    snapshot: vi.fn().mockResolvedValue({ status: 'READY' }),
    afterReady: vi.fn(),
  } as unknown as import('@/main/startup/restoreActiveRun').ActiveRunStartup;
}
