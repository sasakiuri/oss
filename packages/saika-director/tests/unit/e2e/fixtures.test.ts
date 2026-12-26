// SPDX-License-Identifier: Apache-2.0
import { access, rm } from 'node:fs/promises';
import { _electron as electron } from '@playwright/test';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeDirector, launchDirector, type RunningDirector } from '../../../e2e/fixtures';

const desktop = vi.hoisted(() => ({
  childProcess: { exitCode: null as number | null, signalCode: null as NodeJS.Signals | null },
  process: vi.fn(),
  close: vi.fn(),
}));

vi.mock('@playwright/test', () => ({
  _electron: {
    launch: vi.fn(async () => ({ process: desktop.process, close: desktop.close })),
  },
}));
vi.mock('electron', () => ({ default: 'electron' }));

describe('Director E2E process cleanup', () => {
  let running: RunningDirector | undefined;

  beforeEach(() => {
    desktop.childProcess.exitCode = null;
    desktop.childProcess.signalCode = null;
    desktop.process.mockReset().mockReturnValue(desktop.childProcess);
    desktop.close.mockReset().mockImplementation(async () => {
      desktop.childProcess.exitCode = 0;
    });
  });

  afterEach(async () => {
    await closeDirector(running);
    running = undefined;
  });

  it('removes the profile and propagates a failed launch', async () => {
    const failure = new Error('Launch failed');
    let profile: string | undefined;
    vi.mocked(electron.launch).mockImplementationOnce(async (options) => {
      const prefix = '--user-data-dir=';
      profile = options?.args?.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
      throw failure;
    });
    try {
      await expect(launchDirector()).rejects.toBe(failure);
      expect(profile).toBeTruthy();
      await expect(access(profile!)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  it('cleans up an exited application after Playwright disposes its process accessor', async () => {
    running = await launchDirector();
    expect(running.childProcess).toBe(desktop.childProcess);
    await expect(access(running.userDataDirectory)).resolves.toBeUndefined();
    desktop.childProcess.exitCode = 0;
    desktop.process.mockImplementation(() => {
      throw new TypeError('Disposed Playwright process handle');
    });

    await closeDirector(running);

    expect(desktop.process).toHaveBeenCalledTimes(1);
    expect(desktop.close).not.toHaveBeenCalled();
    await expect(access(running.userDataDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('closes a live application before removing its user data', async () => {
    running = await launchDirector();
    desktop.close.mockImplementation(async () => {
      await expect(access(running!.userDataDirectory)).resolves.toBeUndefined();
      desktop.childProcess.exitCode = 0;
    });

    await closeDirector(running);

    expect(desktop.close).toHaveBeenCalledOnce();
    await expect(access(running.userDataDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not contact Playwright again when the application exited through a signal', async () => {
    running = await launchDirector();
    desktop.childProcess.signalCode = 'SIGTERM';

    await closeDirector(running);

    expect(desktop.process).toHaveBeenCalledTimes(1);
    expect(desktop.close).not.toHaveBeenCalled();
    await expect(access(running.userDataDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
