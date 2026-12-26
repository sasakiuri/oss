// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InstallLifecycle } from '../src/InstallLifecycle';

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
