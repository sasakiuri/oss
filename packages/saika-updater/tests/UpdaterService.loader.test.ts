// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UpdaterService } from '../src/UpdaterService';

const runtime = vi.hoisted(() => {
  class BaseUpdater {
    autoDownload = false;
    autoInstallOnAppQuit = true;
    allowDowngrade = true;
    allowPrerelease = false;
    on = vi.fn().mockReturnThis();
    checkForUpdates = vi.fn(async () => undefined);
    quitAndInstall = vi.fn();
  }
  class AppImageUpdater extends BaseUpdater {}
  class NsisUpdater extends BaseUpdater {}
  return {
    BaseUpdater,
    AppImageUpdater,
    NsisUpdater,
    updater: new BaseUpdater(),
    safeNsis: new NsisUpdater(),
    safeAppImage: new AppImageUpdater(),
  };
});
vi.mock('electron-updater', () => ({
  get autoUpdater() {
    return runtime.updater;
  },
  AppImageUpdater: runtime.AppImageUpdater,
  NsisUpdater: runtime.NsisUpdater,
}));
vi.mock('../src/SafeNsisUpdater', () => ({
  SafeNsisUpdater: class {
    constructor() {
      return runtime.safeNsis;
    }
  },
}));
vi.mock('../src/SafeAppImageUpdater', () => ({
  SafeAppImageUpdater: class {
    constructor() {
      return runtime.safeAppImage;
    }
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('default updater loading', () => {
  it.each([
    ['AppImageUpdater', 'linux', false, 'safeAppImage'],
    ['AppImageUpdater', 'linux', true, 'updater'],
    ['AppImageUpdater', 'linux', undefined, 'updater'],
    ['AppImageUpdater', 'win32', false, 'updater'],
    ['AppImageUpdater', 'darwin', false, 'updater'],
    ['NsisUpdater', 'win32', false, 'safeNsis'],
    ['NsisUpdater', 'win32', true, 'updater'],
    ['NsisUpdater', 'win32', undefined, 'updater'],
    ['NsisUpdater', 'linux', false, 'updater'],
    ['NsisUpdater', 'darwin', false, 'updater'],
    ['BaseUpdater', 'linux', false, 'updater'],
  ] as const)(
    'selects the installer for %s on %s with quit installation %s',
    async (provider, platform, autoInstallOnAppQuit, expected) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
      // A provider that does not expose a logger need not allow adding one.
      runtime.updater = Object.seal(new runtime[provider]());
      const service = new UpdaterService({ isPackaged: true, currentVersion: '1.0.0', autoInstallOnAppQuit });
      await service.checkForUpdates();

      for (const installer of ['updater', 'safeNsis', 'safeAppImage'] as const) {
        expect(runtime[installer].checkForUpdates).toHaveBeenCalledTimes(installer === expected ? 1 : 0);
      }
    },
  );
});
