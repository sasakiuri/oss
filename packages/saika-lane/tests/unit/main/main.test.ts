// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createElectronMainMock, mockElectronMain, type ElectronMainMock } from '../../helpers/mockElectronMain';
import { mockMainServiceConstruction } from '../../helpers/mockMainServices';

const TARGET_MANUFACTURERS = ['SIUS', 'MEYTON', 'DISAG', 'CUSTOM', 'KOHTO'];

interface SavedConnection {
  portName: string;
  manufacturer: string;
  deviceId: string;
  serialNumber?: string;
  vendorId?: string;
  productId?: string;
}

interface MainHarnessOptions {
  /** Ports reported by the startup USB scan. */
  ports?: Array<{ path: string; vendorId?: string; serialNumber?: string }> | Error;
  /** Legacy electron-store values read by the real settings store. */
  legacyStorage?: Record<string, unknown>;
  /** Replaces the settings store with one that returns this connection; omit to keep the real store. */
  savedConnection?: SavedConnection | null;
  /** Holds startup restoration until `releaseStartup` is called. */
  deferStartup?: boolean;
}

const crashes = vi.hoisted(() => ({ recordCrashes: vi.fn() }));
vi.mock('@sasakiuri/saika-platform/record-crashes', () => crashes);

const commandExecute = vi.fn();
const saveConnectionSettings = vi.fn();
const disposeModules = vi.fn();
const fileLog = { error: vi.fn() };
const logger = {
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};
let userDataPath: string;
let electron: ElectronMainMock;
let releaseStartup: (() => void) | null;
let loadedRegistry: Record<string, unknown> | undefined;

/** Keeps main.ts, window binding and auto-connect real; replaces services and I/O. */
function setupMainHarness({
  ports = [],
  legacyStorage = {},
  savedConnection,
  deferStartup = false,
}: MainHarnessOptions = {}): void {
  // The mock registry outlives vi.resetModules(); drop the per-case replacements of earlier tests.
  vi.doUnmock('@/main/modules/settings/infra/AppSettingsStore');
  vi.doUnmock('@/main/updater/AppUpdater');
  mockMainServiceConstruction();
  mockElectronMain(electron);
  vi.doMock('@/main/startup/restoreActiveRun', () => ({
    ActiveRunStartup: class {
      callbacks: Array<() => Promise<void>> = [];
      afterReady = (callback: () => Promise<void>) => this.callbacks.push(callback);
      timingReady = vi.fn();
      snapshot = async () => ({ status: 'READY' });
      restore = vi.fn(() => {
        const runAfterReady = () => {
          for (const callback of this.callbacks) void callback();
        };
        if (!deferStartup) {
          runAfterReady();
          return Promise.resolve({ status: 'READY' });
        }
        return new Promise((resolve) => {
          releaseStartup = () => {
            resolve({ status: 'READY' });
            runAfterReady();
          };
        });
      });
    },
  }));
  vi.doMock('@/main/shared-infra/compat/setupCjsCompat', () => ({}));
  vi.doMock('@/main/modules/connection', () => ({
    ConnectSavedTargetToken: { name: 'ConnectSavedTarget' },
  }));
  vi.doMock('@/main/modules/connection/infra/usb/USBConnectionManager', () => ({
    USBConnectionManager: class {
      on = vi.fn();
      listPorts = vi.fn(async () => {
        if (ports instanceof Error) throw ports;
        return ports;
      });
    },
  }));
  vi.doMock('@/main/modules/settings/infra/LocalStorageAdapter', () => ({
    LocalStorageAdapter: class {
      private readonly store = new Map<string, unknown>(Object.entries(legacyStorage));

      get<T>(key: string): T | undefined {
        return this.store.get(key) as T | undefined;
      }

      set(key: string, value: unknown): void {
        this.store.set(key, value);
      }

      has(key: string): boolean {
        return this.store.has(key);
      }

      delete(key: string): void {
        this.store.delete(key);
      }
    },
  }));
  if (savedConnection !== undefined) {
    vi.doMock('@/main/modules/settings/infra/AppSettingsStore', () => ({
      AppSettingsStore: class {
        getAll() {
          return { connection: savedConnection };
        }

        getConnectionSettings() {
          return savedConnection;
        }

        saveConnectionSettings = saveConnectionSettings;
      },
    }));
  }
  // Auto-connect passes the raw value on, so the assertions can compare plain strings.
  vi.doMock('@/main/modules/target/domain/TargetManufacturer', () => ({
    TargetManufacturer: {
      fromValue: vi.fn((value: string) => {
        if (!TARGET_MANUFACTURERS.includes(value)) {
          throw new Error(`Invalid manufacturer: ${value}`);
        }
        return value;
      }),
    },
  }));
  vi.doMock('@/main/shared-infra/cqrs', () => ({
    CommandBus: class {
      execute = commandExecute;
      use = vi.fn();
    },
    QueryBus: class {
      use = vi.fn();
    },
    CommandLoggingMiddleware: class {},
    QueryLoggingMiddleware: class {},
  }));
  vi.doMock('@/main/shared-infra/events/TypedEventBus', () => ({
    TypedEventBus: class {
      on = vi.fn(() => () => undefined);
    },
  }));
  vi.doMock('@/main/shared-infra/ipc', () => ({
    ContractEventForwarder: class {
      start = vi.fn();
      stop = vi.fn();
    },
  }));
  vi.doMock('@/main/shared-infra/ipc/IpcRouter', () => ({
    IpcRouter: class {
      register = vi.fn();
    },
  }));
  vi.doMock('@/main/shared-infra/logging', () => ({
    getLogger: () => logger,
    initializeLogger: () => logger,
    Logger: { getInstance: () => fileLog },
  }));
  vi.doMock('@/main/composition/ModuleLoader', () => ({
    ModuleLoader: class {
      load = vi.fn((_modules: unknown, registry: Record<string, unknown>) => {
        loadedRegistry = registry;
        return { eventForwarding: [], dispose: disposeModules };
      });
    },
  }));
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function startMain(): Promise<void> {
  await import('@/main/main');
  await flushMicrotasks();
}

async function finishRendererLoad(): Promise<void> {
  expect(electron.didFinishLoad).toBeTypeOf('function');

  electron.didFinishLoad?.();
  await flushMicrotasks();
}

async function expectAutoConnect(connection: Record<string, unknown>): Promise<void> {
  await vi.waitFor(() =>
    expect(commandExecute).toHaveBeenCalledWith({ name: 'ConnectSavedTarget' }, expect.objectContaining(connection)),
  );
}

beforeEach(() => {
  vi.resetModules();
  userDataPath = mkdtempSync(join(tmpdir(), 'saika-lane-main-'));
  electron = createElectronMainMock(userDataPath);
  releaseStartup = null;
  loadedRegistry = undefined;
  commandExecute.mockReset();
  saveConnectionSettings.mockReset();
  disposeModules.mockReset();
  commandExecute.mockResolvedValue({ connectionId: 'startup-connection' });
  Object.values(logger).forEach((mockFn) => mockFn.mockReset());
});

afterEach(() => {
  rmSync(userDataPath, { recursive: true, force: true });
});

describe.each([
  { manufacturer: 'KOHTO', deviceId: 'BPT216', baudRate: 115200 },
  { manufacturer: 'DISAG', deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE', baudRate: 9600 },
])('main.ts auto-connect for $deviceId', ({ manufacturer, deviceId, baudRate }) => {
  beforeEach(async () => {
    setupMainHarness({
      ports: [{ path: 'COM9', serialNumber: 'KNOWN' }],
      savedConnection: { portName: 'COM9', manufacturer, deviceId, serialNumber: 'KNOWN' },
      deferStartup: true,
    });
    await startMain();
    expect(releaseStartup).toBeTypeOf('function');
  });

  afterEach(() => {
    for (const close of electron.closedHandlers) close();
    for (const quit of electron.willQuitHandlers) quit();
  });

  it('waits for READY when the renderer loads first', async () => {
    await finishRendererLoad();
    await setImmediate();
    expect(commandExecute).not.toHaveBeenCalled();

    releaseStartup?.();
    await expectAutoConnect({ portName: 'COM9', manufacturer, deviceId, baudRate });
    expect(commandExecute).toHaveBeenCalledOnce();
  });

  it('waits for the renderer when startup reaches READY first', async () => {
    releaseStartup?.();
    await setImmediate();
    expect(commandExecute).not.toHaveBeenCalled();

    await finishRendererLoad();
    await expectAutoConnect({ portName: 'COM9', manufacturer, deviceId, baudRate });
    expect(commandExecute).toHaveBeenCalledOnce();
  });
});

async function expectUnconfirmedLegacyPort(settingsDocument: string): Promise<void> {
  writeFileSync(join(userDataPath, 'settings.json'), settingsDocument, 'utf8');
  setupMainHarness({
    legacyStorage: { connectionSettings: { portName: 'COM9', manufacturer: 'KOHTO', deviceId: 'MT201' } },
  });
  await startMain();
  await finishRendererLoad();

  await vi.waitFor(() =>
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('could not be confirmed'),
      'main',
      expect.anything(),
    ),
  );
  expect(commandExecute).not.toHaveBeenCalled();
}

describe('main.ts auto-connect with empty settings document', () => {
  it('leaves an unverified legacy port disconnected when settings.json exists but lacks saved sections', () =>
    expectUnconfirmedLegacyPort('{}\n'));
});

describe('main.ts auto-connect with partial settings document', () => {
  it('leaves an unverified legacy port disconnected when the persisted connection section is incomplete', () =>
    expectUnconfirmedLegacyPort(JSON.stringify({ connection: { portName: 'COM9' } }, null, 2)));
});

describe('main.ts auto-connect with missing legacy manufacturer', () => {
  it('does not attempt auto-connect when the saved legacy manufacturer is missing', async () => {
    setupMainHarness({ legacyStorage: { connectionSettings: { portName: 'COM9', deviceId: 'MT201' } } });
    const { AppSettingsStore } = await import('@/main/modules/settings/infra/AppSettingsStore');
    const { LocalStorageAdapter } = await import('@/main/modules/settings/infra/LocalStorageAdapter');
    const storage = new LocalStorageAdapter({ name: 'saika-lane' });
    const settingsStore = new AppSettingsStore({
      filePath: join(userDataPath, 'settings.json'),
      storage,
    });

    expect(settingsStore.getConnectionSettings()).toBeNull();

    await startMain();
    await finishRendererLoad();

    expect(commandExecute).not.toHaveBeenCalled();
  });
});

describe('main.ts auto-connect discovery failures', () => {
  it.each([
    { ports: new Error('USB unavailable'), manufacturer: 'KOHTO', reason: 'failed to inspect current ports' },
    {
      ports: [{ path: 'COM8', serialNumber: 'KNOWN' }],
      manufacturer: 'RETIRED',
      reason: 'invalid manufacturer',
    },
  ])('skips the saved target when discovery reports $reason', async ({ ports, manufacturer, reason }) => {
    setupMainHarness({
      ports,
      savedConnection: { portName: 'COM9', manufacturer, deviceId: 'MT201', serialNumber: 'KNOWN' },
    });
    await startMain();
    await finishRendererLoad();

    await vi.waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(reason), 'main', {
        error: expect.any(String),
      }),
    );
    expect(commandExecute).not.toHaveBeenCalled();
    expect(saveConnectionSettings).not.toHaveBeenCalled();
  });
});

describe('main.ts auto-connect with partial USB metadata', () => {
  it('skips auto-connect when the saved port is present but only partial USB metadata is reported', async () => {
    setupMainHarness({
      ports: [{ path: 'COM9', vendorId: '0403' }],
      savedConnection: {
        portName: 'COM9',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
    });
    await startMain();
    await finishRendererLoad();

    await vi.waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('could not be confirmed'),
        'main',
        expect.anything(),
      ),
    );
    expect(commandExecute).not.toHaveBeenCalled();
  });
});

describe('main.ts updater close confirmation handling', () => {
  it('re-enables normal close confirmation after a skipped updater close attempt', async () => {
    const updater = { beforeQuitForInstall: null as null | (() => void) };
    setupMainHarness({ savedConnection: null });
    vi.doMock('@/main/updater/AppUpdater', () => ({
      AppUpdater: class {
        constructor(options: { onBeforeQuitForInstall?: () => void }) {
          updater.beforeQuitForInstall = options.onBeforeQuitForInstall ?? null;
        }

        emitCurrentState = vi.fn();
        checkForUpdates = vi.fn(async () => undefined);
      },
    }));
    await startMain();

    expect(updater.beforeQuitForInstall).toBeTypeOf('function');
    expect(electron.closeHandler).toBeTypeOf('function');

    updater.beforeQuitForInstall?.();

    const firstCloseEvent = { preventDefault: vi.fn() };
    electron.closeHandler?.(firstCloseEvent);

    expect(firstCloseEvent.preventDefault).not.toHaveBeenCalled();
    expect(electron.showMessageBox).not.toHaveBeenCalled();

    const secondCloseEvent = { preventDefault: vi.fn() };
    electron.closeHandler?.(secondCloseEvent);
    await Promise.resolve();

    expect(secondCloseEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1);
  });
});

describe('main.ts window close', () => {
  it('quits all windows including print previews only after confirmation', async () => {
    setupMainHarness({ savedConnection: null });
    await startMain();
    const { app } = await import('electron');
    const event = { preventDefault: vi.fn() };
    electron.closeHandler?.(event);
    await Promise.resolve();
    expect(app.quit).not.toHaveBeenCalled();
    electron.showMessageBox.mockResolvedValueOnce({ response: 0 });
    electron.closeHandler?.(event);
    await Promise.resolve();
    expect(app.quit).toHaveBeenCalledOnce();
    const quitting = { preventDefault: vi.fn() };
    electron.closeHandler?.(quitting);
    expect(quitting.preventDefault).not.toHaveBeenCalled();
    expect(electron.showMessageBox).toHaveBeenCalledTimes(2);
  });

  it('releases the modules first when the main window closes', async () => {
    setupMainHarness({ savedConnection: null });
    await startMain();
    expect(disposeModules).not.toHaveBeenCalled();

    electron.closedHandlers[0]?.();
    expect(disposeModules).toHaveBeenCalledOnce();

    for (const handler of electron.closedHandlers.slice(1)) handler();
    expect(disposeModules).toHaveBeenCalledOnce();
  });
});

describe('main.ts shot injection (owner decision #20)', () => {
  it.each([
    [true, false, ['--saika-lane-operator']],
    [false, true, ['--saika-lane-operator', '--saika-lane-shot-injection']],
  ])(
    'with app.isPackaged=%s serves it: %s, and tells the preload with %j',
    async (isPackaged, served, additionalArguments) => {
      electron.isPackaged = isPackaged;
      setupMainHarness({ savedConnection: null });
      await startMain();

      expect(loadedRegistry?.shotInjection).toBe(served);
      expect(electron.windowOptions).toHaveLength(1);
      const { webPreferences } = electron.windowOptions[0] as { webPreferences: { additionalArguments?: string[] } };
      expect(webPreferences.additionalArguments).toEqual(additionalArguments);
    },
  );
});

describe('main.ts crash recording', () => {
  it('writes main-process failures to the Lane log without handling them', async () => {
    crashes.recordCrashes.mockClear();
    setupMainHarness();
    await startMain();
    expect(crashes.recordCrashes).toHaveBeenCalledOnce();
    const record = crashes.recordCrashes.mock.calls[0]![0] as (origin: string, error: unknown) => void;
    const write = fileLog.error;
    write.mockClear();

    const failure = new Error('lost connection');
    record('unhandledRejection', failure);
    record('uncaughtException', 'thrown text');

    expect(write).toHaveBeenNthCalledWith(1, 'Main process failure (unhandledRejection)', {
      source: 'main',
      error: failure.stack,
    });
    expect(write).toHaveBeenNthCalledWith(2, 'Main process failure (uncaughtException)', {
      source: 'main',
      error: 'thrown text',
    });
  });
});
