// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BrowserWindow, ipcMain } from 'electron';
import { vi } from 'vitest';

import { createLaneApp } from '@/main/composition/createLaneApp';
import { ModuleLoader } from '@/main/composition/ModuleLoader';
import { ActiveRunStartup } from '@/main/startup/restoreActiveRun';

import { createMockStartup, createMockStorage, createMockUSBManager } from './mockDependencies';

// Load the application modules once in this test file. Each registration still creates its own
// window, storage and services, with the build mode read from the current Electron instance.
const { main, createElectronMainMock } = await vi.hoisted(async () => {
  const { createElectronMainMock, mockElectronMain } = await import('./mockElectronMain');
  const main = createElectronMainMock('');
  mockElectronMain(main);
  return { main, createElectronMainMock };
});

vi.mock('@/main/shared-infra/logging/createLogger', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { initializeLogger: () => logger, getLogger: () => logger, resetLogger: vi.fn() };
});
vi.mock('@/main/modules/settings/infra/LocalStorageAdapter', () => ({
  LocalStorageAdapter: function () {
    return createMockStorage();
  },
}));
vi.mock('@/main/modules/connection/infra/usb/USBConnectionManager', () => ({
  USBConnectionManager: function () {
    return createMockUSBManager();
  },
}));
vi.mock('@/main/updater/AppUpdater', () => ({ AppUpdater: class {} }));

/** Capture the channels and event rules the actual application registers, without loading a renderer. */
export function loadLaneBindings(shotInjection: boolean) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'lane-bindings-'));
  Object.assign(main, createElectronMainMock(userDataPath), { isPackaged: !shotInjection });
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
    try {
      for (const close of main.closedHandlers) close();
      for (const quit of main.willQuitHandlers) quit();
    } finally {
      load.mockRestore();
      restore.mockRestore();
      rmSync(userDataPath, { recursive: true, force: true });
    }
  }
}
