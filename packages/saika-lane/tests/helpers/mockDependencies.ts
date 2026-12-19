// SPDX-License-Identifier: MIT
import { vi } from 'vitest';

import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { ShotRoutingDeps } from '@/main/modules/connection/application/ShotRoutingService';
import type { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import type { IUSBConnectionManager } from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { PrintWindowService } from '@/main/modules/report/infra/PrintWindowService';
import type { ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { IAppSettingsStore } from '@/main/modules/settings/application/IAppSettingsStore';
import type { IShotObservationRepository } from '@/main/modules/shot-observation/domain/IShotObservationRepository';
import type { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';
import { PrintSettingsSchema, type AppSettingsDto } from '@/shared/ipc/contracts';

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
  const listeners = new Map<string, Set<Function>>();

  return {
    emit: vi.fn((event) => {
      const handlers = listeners.get(event.type);
      if (handlers) {
        for (const handler of handlers) {
          handler(event);
        }
      }
    }),
    on: vi.fn((eventType: string, handler: Function) => {
      if (!listeners.has(eventType)) {
        listeners.set(eventType, new Set());
      }
      listeners.get(eventType)!.add(handler);
      return () => {
        listeners.get(eventType)?.delete(handler);
      };
    }),
  } as unknown as IEventBus;
}

export function createMockIpcRouter(): IpcRouter {
  return {
    register: vi.fn(),
  } as unknown as IpcRouter;
}

export function createMockMqttClient(): IMqttClientService {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    publish: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue(undefined),
    unsubscribe: vi.fn().mockResolvedValue(undefined),
    setWill: vi.fn(),
    clearWill: vi.fn(),
    onMessage: vi.fn().mockReturnValue(() => {}),
    onConnect: vi.fn().mockReturnValue(() => {}),
    onDisconnect: vi.fn().mockReturnValue(() => {}),
    isConnected: vi.fn().mockReturnValue(true),
  };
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

export function createMockConnectionRepository(): IConnectionRepository {
  return {
    save: vi.fn(),
    findById: vi.fn().mockResolvedValue(null),
    findAll: vi.fn().mockResolvedValue([]),
    delete: vi.fn(),
    findActive: vi.fn().mockResolvedValue(null),
    findHistory: vi.fn().mockResolvedValue([]),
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

export function createMockUSBManager(): IUSBConnectionManager {
  const eventListeners = new Map<string, Set<Function>>();

  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    reconnect: vi.fn(),
    getStatus: vi.fn(),
    listPorts: vi.fn().mockResolvedValue([]),
    on: vi.fn((event: string, listener: Function) => {
      if (!eventListeners.has(event)) {
        eventListeners.set(event, new Set());
      }
      eventListeners.get(event)!.add(listener);
      return () => {
        eventListeners.get(event)?.delete(listener);
      };
    }),
    setSessionContextProvider: vi.fn(),
    setOnShotDetected: vi.fn(),
    resetShotCounter: vi.fn(),
    sendMode: vi.fn().mockResolvedValue(undefined),
  } as unknown as IUSBConnectionManager;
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
  let settings: AppSettingsDto = {
    printing: PrintSettingsSchema.parse({}),
    connection: {
      portName: '',
      manufacturer: 'KOHTO' as const,
      deviceId: '',
      serialNumber: '',
      vendorId: '',
      productId: '',
    },
    userPreferences: {
      laneNumber: 1,
      discipline: null,
      competitionTypeId: '',
      audioVolume: 50,
    },
    mqtt: {
      enabled: false,
      brokerUrl: '',
      laneAlias: '',
      autoConnect: false,
      laneId: '550e8400-e29b-41d4-a716-446655440000',
    },
  };

  return {
    getAll: vi.fn(() => settings),
    replaceAll: vi.fn((nextSettings) => {
      settings = {
        printing: PrintSettingsSchema.parse(nextSettings.printing ?? {}),
        connection: {
          portName: nextSettings.connection.portName ?? '',
          manufacturer: nextSettings.connection.manufacturer ?? 'KOHTO',
          deviceId: nextSettings.connection.deviceId ?? '',
          serialNumber: nextSettings.connection.serialNumber ?? '',
          vendorId: nextSettings.connection.vendorId ?? '',
          productId: nextSettings.connection.productId ?? '',
        },
        userPreferences: {
          laneNumber: nextSettings.userPreferences.laneNumber ?? 1,
          discipline: nextSettings.userPreferences.discipline ?? null,
          competitionTypeId: nextSettings.userPreferences.competitionTypeId ?? '',
          audioVolume: nextSettings.userPreferences.audioVolume ?? 50,
        },
        mqtt: {
          enabled: nextSettings.mqtt.enabled ?? false,
          brokerUrl: nextSettings.mqtt.brokerUrl ?? '',
          laneAlias: nextSettings.mqtt.laneAlias ?? '',
          autoConnect: nextSettings.mqtt.autoConnect ?? false,
          laneId: nextSettings.mqtt.laneId ?? settings.mqtt.laneId,
        },
      };
      return settings;
    }),
    getConnectionSettings: vi.fn(() =>
      settings.connection.portName
        ? {
            portName: settings.connection.portName,
            manufacturer: settings.connection.manufacturer,
            ...(settings.connection.deviceId ? { deviceId: settings.connection.deviceId } : {}),
            ...(settings.connection.serialNumber ? { serialNumber: settings.connection.serialNumber } : {}),
            ...(settings.connection.vendorId ? { vendorId: settings.connection.vendorId } : {}),
            ...(settings.connection.productId ? { productId: settings.connection.productId } : {}),
          }
        : null,
    ),
    saveConnectionSettings: vi.fn((connection) => {
      settings = {
        ...settings,
        connection: {
          portName: connection.portName,
          manufacturer: connection.manufacturer,
          deviceId: connection.deviceId ?? '',
          serialNumber: connection.serialNumber ?? '',
          vendorId: connection.vendorId ?? '',
          productId: connection.productId ?? '',
        },
      };
      return settings;
    }),
    getUserPreferences: vi.fn(() => ({
      ...(settings.userPreferences.laneNumber !== 1 ? { laneNumber: settings.userPreferences.laneNumber } : {}),
      ...(settings.userPreferences.audioVolume !== 50 ? { audioVolume: settings.userPreferences.audioVolume } : {}),
      ...(settings.userPreferences.discipline ? { discipline: settings.userPreferences.discipline } : {}),
      ...(settings.userPreferences.competitionTypeId
        ? { competitionTypeId: settings.userPreferences.competitionTypeId }
        : {}),
    })),
    saveUserPreferences: vi.fn((preferences) => {
      settings = {
        ...settings,
        userPreferences: {
          ...settings.userPreferences,
          ...(preferences.laneNumber !== undefined ? { laneNumber: preferences.laneNumber } : {}),
          ...(preferences.audioVolume !== undefined ? { audioVolume: preferences.audioVolume } : {}),
          ...(preferences.discipline !== undefined ? { discipline: preferences.discipline } : {}),
          ...(preferences.competitionTypeId !== undefined ? { competitionTypeId: preferences.competitionTypeId } : {}),
        },
      };
      return settings;
    }),
    getMqttSettings: vi.fn(() => settings.mqtt),
    saveMqttSettings: vi.fn((mqttSettings) => {
      settings = {
        ...settings,
        mqtt: mqttSettings,
      };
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
