// SPDX-License-Identifier: Apache-2.0
import { unlink } from 'node:fs/promises';

import { replaceFile } from '@sasakiuri/saika-platform/files';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLoginStart } from '../src/main/loginStart';

const app = vi.hoisted(() => ({
  isPackaged: true,
  getPath: vi.fn(() => '/opt/saika-vista'),
  setLoginItemSettings: vi.fn(),
  getLoginItemSettings: vi.fn(() => ({ openAtLogin: false })),
}));
vi.mock('electron', () => ({ app }));
vi.mock('node:os', () => ({ homedir: () => '/home/vista-test' }));
vi.mock('node:fs/promises', () => ({
  unlink: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@sasakiuri/saika-platform/files', () => ({
  replaceFile: vi.fn().mockResolvedValue({ durable: true }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  app.isPackaged = true;
  vi.stubEnv('APPIMAGE', undefined);
});
afterEach(() => vi.unstubAllEnvs());

it('rejects login startup in a development build without changing the OS setting', async () => {
  app.isPackaged = false;
  await expect(setLoginStart(true)).rejects.toThrow('Login startup is available in the installed application');
  expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  expect(replaceFile).not.toHaveBeenCalled();
  expect(unlink).not.toHaveBeenCalled();
});

describe('Native login startup setting', () => {
  beforeEach(() => {
    // Exercise the mocked Electron API on Linux without touching the host's login settings.
    if (process.platform !== 'linux') return;
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...original, value: 'win32' });
    return () => {
      Object.defineProperty(process, 'platform', original);
    };
  });

  it('propagates a native registration failure without reading a previous setting as confirmation', async () => {
    const failure = new Error('Registration failed');
    app.setLoginItemSettings.mockImplementationOnce(() => {
      throw failure;
    });
    await expect(setLoginStart(true)).rejects.toBe(failure);
    expect(app.getLoginItemSettings).not.toHaveBeenCalled();
    expect(replaceFile).not.toHaveBeenCalled();
  });

  it.each([true, false])('confirms that the OS applied openAtLogin=%s', async (enabled) => {
    app.getLoginItemSettings.mockReturnValue({ openAtLogin: enabled });
    await setLoginStart(enabled);
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: enabled, path: '/opt/saika-vista' });
    expect(app.getPath).toHaveBeenCalledWith('exe');
    expect(app.getLoginItemSettings).toHaveBeenCalledOnce();
    expect(replaceFile).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
  });

  it.each([true, false])('reports when the OS did not apply openAtLogin=%s', async (enabled) => {
    app.getLoginItemSettings.mockReturnValue({ openAtLogin: !enabled });
    await expect(setLoginStart(enabled)).rejects.toThrow(
      'The operating system did not apply the login startup setting',
    );
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: enabled, path: '/opt/saika-vista' });
  });
});

describe.skipIf(process.platform !== 'linux')('Linux login startup location', () => {
  it.each([
    [undefined, '/home/vista-test/.config'],
    ['', '/home/vista-test/.config'],
    ['relative/config', '/home/vista-test/.config'],
    ['/custom/config', '/custom/config'],
  ])('enables and disables login startup under XDG_CONFIG_HOME=%j', async (configured, expected) => {
    vi.stubEnv('XDG_CONFIG_HOME', configured);
    await setLoginStart(true);
    expect(replaceFile).toHaveBeenCalledWith(
      `${expected}/autostart/saika-vista.desktop`,
      expect.stringContaining('[Desktop Entry]'),
      { mode: 0o600 },
    );
    await setLoginStart(false);
    expect(unlink).toHaveBeenCalledWith(`${expected}/autostart/saika-vista.desktop`);
  });
});
