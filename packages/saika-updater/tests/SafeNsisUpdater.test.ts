// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { NsisUpdater } from 'electron-updater';
import type { AppAdapter } from 'electron-updater/out/AppAdapter.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SafeNsisUpdater } from '../src/SafeNsisUpdater';

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

// Keep the real NSIS argument construction. Never start an executable or quit the test process.
class TestUpdater extends SafeNsisUpdater {
  readonly launch = vi.fn();

  protected override async spawnLog(command: string, args?: string[]): Promise<boolean> {
    this.launch(command, args);
    return true;
  }
}

const content = 'an approved installer';
const checksum = createHash('sha512').update(content).digest('base64');
let cache: string;
let file: string;
let updater: TestUpdater;
let helper: {
  file: string;
  packageFile: string | null;
  downloadedFileInfo: { sha512: string; isAdminRightsRequired: boolean };
};

beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), 'saika-nsis-'));
  const pending = join(cache, 'pending');
  await mkdir(pending);
  file = join(pending, 'Saika setup.exe');
  await writeFile(file, content);
  updater = new TestUpdater(null, { version: '1.0.0' } as AppAdapter);
  updater.logger = null;
  helper = { file, packageFile: null, downloadedFileInfo: { sha512: checksum, isAdminRightsRequired: false } };
  Object.defineProperty(updater, 'downloadedUpdateHelper', { value: helper });
  vi.spyOn(NsisUpdater.prototype, 'quitAndInstall').mockImplementation(function (this: NsisUpdater, silent, force) {
    this.install(silent, force);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(cache, { recursive: true, force: true });
});

describe('SafeNsisUpdater', () => {
  it('passes only a verified standalone copy to NSIS and excludes a second installation', async () => {
    expect(updater.disableWebInstaller).toBe(true);
    const installation = updater.quitAndInstall(false, true);
    await expect(updater.quitAndInstall()).rejects.toThrow('already');
    await installation;
    await expect(updater.quitAndInstall()).rejects.toThrow('already');
    expect(updater.launch).toHaveBeenCalledOnce();
    const [staged, args] = updater.launch.mock.calls[0]!;
    expect(dirname(dirname(staged))).toBe(dirname(file));
    expect(staged).toMatch(/\.exe$/i);
    expect(args).toEqual(['--updated', '--force-run']);
    await writeFile(file, 'a later download');
    expect(await readFile(staged, 'utf8')).toBe(content);
  });

  it('rejects a replacement of equal length, removes only its staging directory and allows retry', async () => {
    await writeFile(file, 'x'.repeat(content.length));
    await expect(updater.quitAndInstall()).rejects.toThrow('checksum');
    expect(updater.launch).not.toHaveBeenCalled();
    expect(await readdir(dirname(file))).toEqual(['Saika setup.exe']);
    await writeFile(file, content);
    await updater.quitAndInstall();
    expect(updater.launch).toHaveBeenCalledOnce();
  });

  it('keeps the original rejection and never retries from a copy that could not be removed', async () => {
    const warn = vi.fn();
    updater.logger = { info: vi.fn(), warn, error: vi.fn() };
    const problem = 'staging directory is busy';
    const cleanup = vi.mocked(rm).mockClear();
    cleanup.mockRejectedValueOnce(Object.assign(new Error(problem), { code: 'EBUSY' }));
    const rejected = 'x'.repeat(content.length);
    await writeFile(file, rejected);

    await expect(updater.quitAndInstall()).rejects.toThrow('checksum');
    expect(updater.launch).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(problem));
    expect(cleanup).toHaveBeenCalledOnce();
    const leftover = join(String(cleanup.mock.calls[0]![0]), 'installer.exe');
    expect(await readFile(leftover, 'utf8')).toBe(rejected);

    await writeFile(file, content);
    await updater.quitAndInstall(false, true);
    expect(updater.launch).toHaveBeenCalledOnce();
    const [verified] = updater.launch.mock.calls[0]!;
    expect(verified).not.toBe(leftover);
    expect(await readFile(verified, 'utf8')).toBe(content);
    expect(await readFile(leftover, 'utf8')).toBe(rejected);
  });

  it('cannot start an unchecked installer through the synchronous install method', () => {
    expect(updater.install()).toBe(false);
    expect(updater.launch).not.toHaveBeenCalled();
  });

  it('rejects an unavailable digest and a separately downloaded web package', async () => {
    helper.downloadedFileInfo.sha512 = '';
    await expect(updater.quitAndInstall()).rejects.toThrow('standalone');
    helper.downloadedFileInfo.sha512 = checksum;
    helper.packageFile = join(cache, 'external.7z');
    await expect(updater.quitAndInstall()).rejects.toThrow('standalone');
    expect(updater.launch).not.toHaveBeenCalled();
  });

  it('stops if the active download changes during staging', async () => {
    const installing = updater.quitAndInstall();
    helper.downloadedFileInfo = { ...helper.downloadedFileInfo, isAdminRightsRequired: true };
    await expect(installing).rejects.toThrow('changed');
    expect(updater.launch).not.toHaveBeenCalled();
    expect(await readdir(dirname(file))).toEqual(['Saika setup.exe']);
  });

  it.skipIf(process.platform === 'win32')('does not accept linked executables', async () => {
    helper.file = join(dirname(file), 'alias.exe');
    await symlink(file, helper.file);
    await expect(updater.quitAndInstall()).rejects.toThrow('regular');
    expect(updater.launch).not.toHaveBeenCalled();
  });
});
