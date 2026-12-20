// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { vi } from 'vitest';

import { createMockStartup, createMockStorage, createMockUSBManager } from './mockDependencies';
import { createElectronMainMock, mockElectronMain } from './mockElectronMain';

/** Capture the channels and event rules the actual application registers, without loading a renderer. */
export async function loadLaneBindings(shotInjection: boolean) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'lane-bindings-'));
  const main = createElectronMainMock(userDataPath);
  main.isPackaged = !shotInjection;
  // Reload the registrar with this instance of Electron for each build mode.
  vi.resetModules();
  mockElectronMain(main);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  vi.doMock('@/main/shared-infra/logging/createLogger', () => ({
    initializeLogger: () => logger,
    getLogger: () => logger,
    resetLogger: vi.fn(),
  }));
  vi.doMock('@/main/modules/settings/infra/LocalStorageAdapter', () => ({
    LocalStorageAdapter: function () {
      return createMockStorage();
    },
  }));
  vi.doMock('@/main/modules/connection/infra/usb/USBConnectionManager', () => ({
    USBConnectionManager: function () {
      return createMockUSBManager();
    },
  }));
  vi.doMock('@/main/updater/AppUpdater', () => ({ AppUpdater: class {} }));
  try {
    const { BrowserWindow, ipcMain } = await import('electron');
    const { ModuleLoader } = await import('@/main/composition/ModuleLoader');
    const { ActiveRunStartup } = await import('@/main/startup/restoreActiveRun');
    const { createLaneApp } = await import('@/main/composition/createLaneApp');
    const load = vi.spyOn(ModuleLoader.prototype, 'load');
    const restore = vi
      .spyOn(ActiveRunStartup.prototype, 'restore')
      .mockImplementation(() => createMockStartup().snapshot());
    try {
      vi.mocked(ipcMain.handle).mockClear();
      createLaneApp(new BrowserWindow(), {
        userDataPath,
        preloadPath: join(userDataPath, 'preload.js'),
        rendererDirectory: userDataPath,
        shotInjection,
      });
      const result = load.mock.results[0];
      if (result?.type !== 'return') throw new Error('Lane module registration did not complete');
      return {
        eventForwarding: result.value.eventForwarding,
        channels: vi.mocked(ipcMain.handle).mock.calls.map(([channel]) => channel),
      };
    } finally {
      for (const close of main.closedHandlers) close();
      for (const quit of main.willQuitHandlers) quit();
      load.mockRestore();
      restore.mockRestore();
    }
  } finally {
    rmSync(userDataPath, { recursive: true, force: true });
    vi.doUnmock('electron');
    vi.doUnmock('@/main/shared-infra/logging/createLogger');
    vi.doUnmock('@/main/modules/settings/infra/LocalStorageAdapter');
    vi.doUnmock('@/main/modules/connection/infra/usb/USBConnectionManager');
    vi.doUnmock('@/main/updater/AppUpdater');
  }
}
