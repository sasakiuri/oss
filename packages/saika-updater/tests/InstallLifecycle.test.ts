// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InstallLifecycle } from '../src/InstallLifecycle';
import { UpdaterService } from '../src/UpdaterService';

const electron = vi.hoisted(() => ({
  app: { releaseSingleInstanceLock: vi.fn(), relaunch: vi.fn(), quit: vi.fn() },
}));
vi.mock('electron', () => electron);

function setup(stop: () => Promise<void> = async () => undefined) {
  const events: string[] = [];
  const lifecycle = new InstallLifecycle({
    stop: vi.fn(stop),
    reportFailure: (message) => events.push('report:' + message),
    logStopFailure: (error) => events.push('stop failed:' + (error as Error).message),
  });
  electron.app.relaunch.mockImplementation(() => events.push('relaunch'));
  electron.app.quit.mockImplementation(() => events.push('quit'));
  return { lifecycle, events };
}

beforeEach(() => vi.clearAllMocks());

describe('InstallLifecycle', () => {
  it('releases the single-instance lock only after the application stopped', async () => {
    let finish!: () => void;
    const { lifecycle } = setup(() => new Promise<void>((resolve) => (finish = resolve)));
    expect(lifecycle.preparing).toBe(false);
    const preparing = lifecycle.prepare();
    expect(lifecycle.preparing).toBe(true);
    await Promise.resolve();
    expect(electron.app.releaseSingleInstanceLock).not.toHaveBeenCalled();
    finish();
    await preparing;
    expect(electron.app.releaseSingleInstanceLock).toHaveBeenCalledOnce();
  });

  it('ignores updater errors before installation began', async () => {
    const { lifecycle, events } = setup();
    lifecycle.recover('Download failed');
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual([]);
  });

  it('recovers once when the updater fails while the operator is confirming a restart', async () => {
    const { lifecycle, events } = setup();
    const autoUpdater = Object.assign(new EventEmitter(), {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      allowPrerelease: false,
      allowDowngrade: false,
      checkForUpdates: async () => undefined,
      quitAndInstall: vi.fn(),
    });
    let confirm!: () => void;
    const service = new UpdaterService({
      currentVersion: '1.0.0',
      isPackaged: true,
      loadAutoUpdater: async () => ({ autoUpdater }),
      beforeInstall: async () => {
        await new Promise<void>((resolve) => (confirm = resolve));
        await lifecycle.prepare();
      },
      onStateChange: (state) => {
        if (state.status === 'error') lifecycle.recover(state.errorMessage ?? 'Failed');
      },
    });
    await service.checkForUpdates();
    autoUpdater.emit('update-downloaded', { version: '1.1.0' });
    const installing = service.quitAndInstall();
    autoUpdater.emit('error', new Error('Update failed'));
    expect(lifecycle.preparing).toBe(false);
    confirm();
    await expect(installing).rejects.toThrow('The update could not be installed.');
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(events).toEqual(['report:The update could not be installed.', 'relaunch', 'quit']));
  });

  it('restarts the current version once, after the stop settled and the current task finished', async () => {
    let finish!: () => void;
    const { lifecycle, events } = setup(() => new Promise<void>((resolve) => (finish = resolve)));
    const preparing = lifecycle.prepare();
    lifecycle.recover('The native installer failed');
    lifecycle.recover('Repeated error');
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual([]);
    finish();
    await preparing;
    await vi.waitFor(() => expect(events).toEqual(['report:The native installer failed', 'relaunch', 'quit']));
  });

  it('recovers from a stop that throws before it can return a promise', async () => {
    const { lifecycle, events } = setup(() => {
      throw new Error('Stop failed');
    });
    await expect(lifecycle.prepare()).rejects.toThrow('Stop failed');
    expect(lifecycle.preparing).toBe(true);
    expect(electron.app.releaseSingleInstanceLock).not.toHaveBeenCalled();
    lifecycle.recover('Stop failed');
    await vi.waitFor(() =>
      expect(events).toEqual(['stop failed:Stop failed', 'report:Stop failed', 'relaunch', 'quit']),
    );
  });

  it('restarts the current version when stopping failed, after recording the failure', async () => {
    const { lifecycle, events } = setup(async () => {
      throw new Error('Cleanup failed');
    });
    await expect(lifecycle.prepare()).rejects.toThrow('Cleanup failed');
    expect(electron.app.releaseSingleInstanceLock).not.toHaveBeenCalled();
    lifecycle.recover('Cleanup failed');
    await vi.waitFor(() =>
      expect(events).toEqual(['stop failed:Cleanup failed', 'report:Cleanup failed', 'relaunch', 'quit']),
    );
  });

  it.each(['logger', 'dialog'])('still restarts once if the failure %s throws', async (source) => {
    const events: string[] = [];
    const lifecycle = new InstallLifecycle({
      stop: async () => {
        throw new Error('Stop failed');
      },
      logStopFailure: () => {
        events.push('logger');
        if (source === 'logger') throw new Error('Log unavailable');
      },
      reportFailure: () => {
        events.push('dialog');
        if (source === 'dialog') throw new Error('Dialog unavailable');
      },
    });
    await expect(lifecycle.prepare()).rejects.toThrow('Stop failed');
    lifecycle.recover('Stop failed');
    lifecycle.recover('Repeated error');
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(['logger', 'dialog']);
    expect(electron.app.relaunch).toHaveBeenCalledOnce();
    expect(electron.app.quit).toHaveBeenCalledOnce();
  });

  it('restarts without a stop logger', async () => {
    const lifecycle = new InstallLifecycle({
      stop: async () => Promise.reject(new Error('Cleanup failed')),
      reportFailure: vi.fn(),
    });
    await lifecycle.prepare().catch(() => undefined);
    lifecycle.recover('failed');
    await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalledOnce());
  });
});
