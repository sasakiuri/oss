// SPDX-License-Identifier: Apache-2.0
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { _electron as electron } from '@playwright/test';
import { expect, it, vi } from 'vitest';

import { closeLane, launchLane } from '../../../e2e/fixtures';

const desktop = vi.hoisted(() => ({
  child: { exitCode: null as number | null, signalCode: null as NodeJS.Signals | null },
  process: vi.fn(),
  waitFor: vi.fn(),
}));

vi.mock('@playwright/test', () => ({
  _electron: {
    launch: vi.fn(async () => ({
      process: desktop.process,
      firstWindow: async () => ({ getByRole: () => ({ waitFor: desktop.waitFor }) }),
    })),
  },
}));
vi.mock('electron', () => ({ default: 'electron' }));

it('removes the newly created profile when Electron cannot start', async () => {
  let profile: string | undefined;
  const failure = new Error('Electron launch failed');
  vi.mocked(electron.launch).mockImplementationOnce(async (options) => {
    const prefix = '--user-data-dir=';
    profile = options?.args?.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
    throw failure;
  });
  try {
    await expect(launchLane()).rejects.toBe(failure);
    expect(profile).toBeTruthy();
    await expect(access(profile!)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    if (profile) await rm(profile, { recursive: true, force: true });
  }
});

it('leaves the saved profile intact if Electron cannot relaunch', async () => {
  const saved = await mkdtemp(join(tmpdir(), 'saika-lane-restart-'));
  const failure = new Error('Relaunch failed');
  vi.mocked(electron.launch).mockRejectedValueOnce(failure);
  try {
    await expect(launchLane(saved)).rejects.toBe(failure);
    await expect(access(saved)).resolves.toBeUndefined();
  } finally {
    await rm(saved, { recursive: true, force: true });
  }
});

it('leaves the original profile with its owner if a restart fails during initialization', async () => {
  const saved = await mkdtemp(join(tmpdir(), 'saika-lane-restart-'));
  const failure = new Error('Window closed');
  desktop.process.mockReturnValue({ exitCode: 1, signalCode: null });
  desktop.waitFor.mockRejectedValueOnce(failure);
  try {
    await expect(launchLane(saved)).rejects.toBe(failure);
    await expect(access(saved)).resolves.toBeUndefined();
  } finally {
    await rm(saved, { recursive: true, force: true });
  }
});

it('can clean up after Playwright disposes the process accessor on exit', async () => {
  desktop.process.mockReturnValue(desktop.child);
  const running = await launchLane();
  try {
    desktop.child.signalCode = 'SIGTERM';
    desktop.process.mockImplementation(() => {
      throw new TypeError('Process handle disposed');
    });
    await closeLane(running);
    await expect(access(running.userDataDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(running.userDataDirectory, { recursive: true, force: true });
  }
});
