// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { UpdaterService, type AutoUpdaterLike, type UpdaterServiceOptions } from '../src/main';
import { AppUpdateStateSchema } from '../src/state';

class FakeAutoUpdater extends EventEmitter {
  logger: AutoUpdaterLike['logger'] = console;
  autoDownload = false;
  autoInstallOnAppQuit = true;
  allowPrerelease = false;
  allowDowngrade = true;
  setFeedURL = vi.fn();
  checkForUpdates = vi.fn<AutoUpdaterLike['checkForUpdates']>(async () => undefined);
  quitAndInstall = vi.fn();
}

function setup(options: Partial<UpdaterServiceOptions> = {}) {
  const autoUpdater = new FakeAutoUpdater();
  const onStateChange = vi.fn();
  const loadAutoUpdater = vi.fn(async () => ({ autoUpdater }));
  const service = new UpdaterService({
    currentVersion: '0.3.0',
    isPackaged: true,
    onStateChange,
    loadAutoUpdater,
    ...options,
  });
  return { autoUpdater, onStateChange, loadAutoUpdater, service };
}

async function downloadUpdate(service: UpdaterService, autoUpdater: FakeAutoUpdater) {
  await service.checkForUpdates();
  autoUpdater.emit('update-downloaded', { version: '0.4.0' });
}

function pendingDownload() {
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((_resolve, fail) => {
    reject = fail;
  });
  return { promise, reject };
}

describe('UpdaterService', () => {
  it('disables the native console logger before exposing the provider to the update feed', async () => {
    const { autoUpdater, service } = setup({ metadataNamespace: 'vista' });
    autoUpdater.setFeedURL.mockImplementationOnce(() => expect(autoUpdater.logger).toBeNull());
    expect((await service.checkForUpdates()).status).toBe('checking');
    expect(autoUpdater.setFeedURL).toHaveBeenCalledOnce();
    expect(autoUpdater.logger).toBeNull();
  });

  it.each([
    [
      Object.assign(new Error('503\nHeaders: Set-Cookie: private'), { statusCode: 503 }),
      'The update server returned HTTP 503.',
    ],
    [
      Object.assign(new Error('Cannot parse feed: private'), { code: 'ERR_UPDATER_INVALID_RELEASE_FEED' }),
      'Update information is unavailable. Try again later.',
    ],
    [
      Object.assign(new Error('Cannot find private'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }),
      'Update information is unavailable. Try again later.',
    ],
    [
      Object.assign(new Error('Failed to read private'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' }),
      'Update information is unavailable. Try again later.',
    ],
    [
      Object.assign(new Error('private'), { code: 'ERR_UPDATER_INVALID_SIGNATURE' }),
      'The update could not be verified.',
    ],
    [Object.assign(new Error('private'), { code: 'ERR_CHECKSUM_MISMATCH' }), 'The update could not be verified.'],
    [Object.assign(new Error('private'), { code: 'ENOSPC' }), 'There is not enough space for the update.'],
    [Object.assign(new Error('getaddrinfo private'), { code: 'ENOTFOUND' }), 'The update server could not be reached.'],
    [
      Object.assign(new Error('private'), { statusCode: '503 private', code: 'private' }),
      'The update could not be completed.',
    ],
    [Object.assign(new Error('private'), { statusCode: 399 }), 'The update could not be completed.'],
    [Object.assign(new Error('private'), { statusCode: 600 }), 'The update could not be completed.'],
    [Object.assign(new Error('private'), { statusCode: 500.5 }), 'The update could not be completed.'],
    [Object.assign(new Error('private'), { statusCode: 400 }), 'The update server returned HTTP 400.'],
    [Object.assign(new Error('private'), { statusCode: 599 }), 'The update server returned HTTP 599.'],
    [
      new Error('Cannot download "https://example.test/update?sig=private", status 403'),
      'The update could not be completed.',
    ],
    ['private'.repeat(100000), 'The update could not be completed.'],
  ] as const)(
    'limits check failure %#: only a public explanation can reach logs or renderers',
    async (failure, expected) => {
      const log = vi.fn();
      const { service, autoUpdater, onStateChange } = setup({ log });
      autoUpdater.checkForUpdates.mockRejectedValueOnce(failure);
      expect(await service.checkForUpdates()).toMatchObject({
        status: 'error',
        errorMessage: expected,
        canCheckForUpdates: true,
      });
      expect(log).toHaveBeenLastCalledWith('warn', 'Updater: failed to complete update operation.', {
        error: expected,
      });
      expect(JSON.stringify([onStateChange.mock.calls, log.mock.calls])).not.toContain('private');
    },
  );

  it('keeps file paths, causes and fields out of install notifications, logs and IPC rejections', async () => {
    const log = vi.fn();
    const { service, autoUpdater, onStateChange } = setup({ log });
    await downloadUpdate(service, autoUpdater);
    const failure = Object.assign(new Error('open /home/private', { cause: new Error('private') }), {
      code: 'EACCES',
      path: '/home/private',
    });
    autoUpdater.quitAndInstall.mockImplementationOnce(() => {
      autoUpdater.emit('error', failure);
      throw failure;
    });
    const expected = 'The update files could not be accessed.';
    const rejection = await service.quitAndInstall().catch((error: unknown) => error);
    expect(rejection).toEqual(new Error(expected));
    expect(rejection).not.toHaveProperty('cause');
    expect(rejection).not.toHaveProperty('path');
    expect(service.getState()).toMatchObject({ status: 'error', errorMessage: expected, canInstallUpdate: true });
    expect(JSON.stringify([onStateChange.mock.calls, log.mock.calls])).not.toContain('private');
    await expect(service.quitAndInstall()).resolves.toBeUndefined();
  });

  it('retains verification and rollback instructions without disclosing backup paths', async () => {
    const { service, autoUpdater } = setup();
    await downloadUpdate(service, autoUpdater);
    const mismatch = 'The staged update does not match the downloaded update checksum.';
    autoUpdater.quitAndInstall.mockRejectedValueOnce(new Error(mismatch));
    await expect(service.quitAndInstall()).rejects.toThrow(mismatch);
    const failure = new AggregateError(
      [new Error('private')],
      'AppImage installation and restoration failed. The previous executable is at /home/private/previous.AppImage.',
    );
    autoUpdater.quitAndInstall.mockRejectedValueOnce(failure);
    await expect(service.quitAndInstall()).rejects.toThrow(
      /AppImage installation and restoration failed.*\.saika-update-/,
    );
    expect(service.getState().errorMessage).not.toContain('private');
  });

  it('does not load the updater or notify state during construction', async () => {
    const { service, loadAutoUpdater, onStateChange } = setup({ isPackaged: false });

    expect(loadAutoUpdater).not.toHaveBeenCalled();
    expect(onStateChange).not.toHaveBeenCalled();
    expect((await service.checkForUpdates()).status).toBe('unsupported');
    expect(loadAutoUpdater).not.toHaveBeenCalled();
    expect(onStateChange).toHaveBeenCalledOnce();
    await expect(service.quitAndInstall()).rejects.toThrow('No downloaded update');
  });

  it('downloads automatically but waits for an explicit install when configured', async () => {
    const { service, autoUpdater } = setup({ autoInstallOnAppQuit: false });

    await downloadUpdate(service, autoUpdater);

    expect(autoUpdater.autoDownload).toBe(true);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
    expect(autoUpdater.allowDowngrade).toBe(false);
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    await service.quitAndInstall();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it('reports an inactive packaged updater as unsupported instead of leaving a pending check', async () => {
    const { service, autoUpdater, onStateChange } = setup();
    autoUpdater.checkForUpdates.mockResolvedValueOnce(null);

    expect(await service.checkForUpdates()).toMatchObject({
      status: 'unsupported',
      canCheckForUpdates: false,
      errorMessage: 'Auto-update is not available for this installation.',
    });
    onStateChange.mockClear();
    await service.checkForUpdates();
    expect(onStateChange).toHaveBeenCalledExactlyOnceWith(service.getState());
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
  });

  it('consumes a later download rejection while reporting its error event only once', async () => {
    const { service, autoUpdater, onStateChange } = setup();
    const download = pendingDownload();
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdater.emit('update-available', { version: '0.4.0' });
      return { downloadPromise: download.promise };
    });

    expect((await service.checkForUpdates()).status).toBe('available');
    onStateChange.mockClear();
    const failure = new Error('download interrupted');
    autoUpdater.emit('error', failure);
    download.reject(failure);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(service.getState()).toMatchObject({ status: 'error', canCheckForUpdates: true });
    expect(onStateChange).toHaveBeenCalledOnce();
    await service.checkForUpdates();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it.each([
    [Object.assign(new Error('feed unreachable'), { code: 'ECONNREFUSED' }), 'The update server could not be reached.'],
    [new Error('private check details'), 'The update could not be completed.'],
  ] as const)(
    'reports the same check failure only once when the provider emits and rejects with %s',
    async (error, message) => {
      const log = vi.fn();
      const { service, autoUpdater, onStateChange } = setup({ log });
      autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
        onStateChange.mockClear();
        autoUpdater.emit('error', error);
        throw error;
      });
      expect(await service.checkForUpdates()).toMatchObject({
        status: 'error',
        errorMessage: message,
      });
      expect(onStateChange).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledOnce();
    },
  );

  it('reports a distinct check rejection after an earlier provider error', async () => {
    const { service, autoUpdater, onStateChange } = setup();
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      onStateChange.mockClear();
      autoUpdater.emit('error', new Error('private provider details'));
      throw Object.assign(new Error('private response'), { statusCode: 503 });
    });

    expect(await service.checkForUpdates()).toMatchObject({
      status: 'error',
      errorMessage: 'The update server returned HTTP 503.',
      canCheckForUpdates: true,
    });
    expect(onStateChange.mock.calls.map(([state]) => state.errorMessage)).toEqual([
      'The update could not be completed.',
      'The update server returned HTTP 503.',
    ]);
  });

  it('allows retry after a cancelled download without an error event and clears obsolete release details', async () => {
    const { service, autoUpdater } = setup();
    const download = pendingDownload();
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdater.emit('update-available', { version: '0.4.0', releaseName: 'Preview', releaseNotes: 'Old notes' });
      return { downloadPromise: download.promise };
    });
    await service.checkForUpdates();
    autoUpdater.emit('download-progress', { percent: 50, transferred: 5, total: 10, bytesPerSecond: 3 });
    download.reject(new Error('cancelled'));
    await Promise.resolve();
    expect(service.getState()).toMatchObject({
      status: 'error',
      canCheckForUpdates: true,
      errorMessage: 'The update was cancelled.',
      downloadPercent: null,
    });
    expect(await service.checkForUpdates()).toMatchObject({
      status: 'checking',
      targetVersion: null,
      releaseName: null,
      releaseNotes: null,
    });
  });

  it('ignores an old download rejection after a retry has started', async () => {
    const { service, autoUpdater } = setup();
    const download = pendingDownload();
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdater.emit('update-available', { version: '0.4.0' });
      return { downloadPromise: download.promise };
    });
    await service.checkForUpdates();
    autoUpdater.emit('error', new Error('offline'));
    await service.checkForUpdates();
    autoUpdater.emit('update-available', { version: '0.5.0' });
    download.reject(new Error('old failure'));
    await Promise.resolve();
    expect(service.getState()).toMatchObject({ status: 'available', targetVersion: '0.5.0', errorMessage: null });
  });

  it.each(['director', 'vista'] as const)(
    'configures isolated %s metadata and keeps prereleases enabled',
    async (namespace) => {
      const { service, autoUpdater } = setup({ metadataNamespace: namespace, currentVersion: '0.3.0-beta.1' });

      await service.checkForUpdates();

      expect(autoUpdater.setFeedURL).toHaveBeenCalledWith({
        provider: 'custom',
        updateProvider: expect.any(Function),
        metadataNamespace: namespace,
      });
      expect(autoUpdater.allowPrerelease).toBe(true);
    },
  );

  it('keeps the packaged update feed for Lane', async () => {
    const { service, autoUpdater } = setup();

    await service.checkForUpdates();

    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
    expect(autoUpdater.allowPrerelease).toBe(false);
  });

  it.each([undefined, 'director', 'vista'] as const)(
    'keeps a stable build on the stable channel with namespace %s even if its metadata contains a hyphen',
    async (metadataNamespace) => {
      const { service, autoUpdater } = setup({ currentVersion: '0.3.0+linux-x64.1.2.3-rc.1', metadataNamespace });
      await service.checkForUpdates();

      expect(autoUpdater.allowPrerelease).toBe(false);
      expect(autoUpdater.setFeedURL).toHaveBeenCalledTimes(metadataNamespace ? 1 : 0);
    },
  );

  it.each([
    ['0.3.0-rc', true],
    ['0.3.0-rc+linux-x64', true],
    ['v0.3.0-rc.1', true],
    ['0.3.0-rc.2+linux-x64', true],
    ['0.3.0-rc2', false],
    ['0.3.0-beta.1+linux-rc', false],
    ['0.3.0-dev.1.2.3-rc.1', false],
  ] as const)(
    'enables the RC fallback only for a first prerelease identifier of rc in %s',
    async (currentVersion, rc) => {
      const { service, autoUpdater } = setup({ currentVersion });
      await service.checkForUpdates();

      expect(autoUpdater.allowPrerelease).toBe(true);
      expect(autoUpdater.setFeedURL).toHaveBeenCalledTimes(rc ? 1 : 0);
    },
  );

  it('enables RC-to-stable updates for Lane without a metadata namespace', async () => {
    const { service, autoUpdater } = setup({ currentVersion: '0.3.0-rc.1' });

    await service.checkForUpdates();

    expect(autoUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: 'custom',
      updateProvider: expect.any(Function),
      metadataNamespace: undefined,
    });
    expect(autoUpdater.allowPrerelease).toBe(true);
    expect(autoUpdater.allowDowngrade).toBe(false);
  });

  it('waits for pending application writes and coalesces simultaneous install requests', async () => {
    let finishWrites!: () => void;
    const pendingWrites = new Promise<void>((resolve) => {
      finishWrites = resolve;
    });
    const beforeInstall = vi.fn(() => pendingWrites);
    const { service, autoUpdater } = setup({ beforeInstall });
    await downloadUpdate(service, autoUpdater);

    const firstInstall = service.quitAndInstall();
    const secondInstall = service.quitAndInstall();

    expect(beforeInstall).toHaveBeenCalledOnce();
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    finishWrites();
    await Promise.all([firstInstall, secondInstall]);
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('cancels the shared installation if the updater fails before preparation finishes', async () => {
    let finish!: () => void;
    const beforeInstall = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
      .mockResolvedValue(undefined);
    const { service, autoUpdater, onStateChange } = setup({ beforeInstall });
    await downloadUpdate(service, autoUpdater);
    onStateChange.mockClear();

    const first = service.quitAndInstall();
    const second = service.quitAndInstall();
    const failure = new Error('update unavailable during shutdown');
    autoUpdater.emit('error', failure);
    // The operator may still be confirming installation. Recovery needs to see the completed stop.
    expect(onStateChange).not.toHaveBeenCalled();
    finish();
    const rejection = await first.catch((error: unknown) => error);
    expect(rejection).toEqual(new Error('The update could not be installed.'));
    expect(rejection).not.toBe(failure);
    await expect(second).rejects.toBe(rejection);
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(beforeInstall).toHaveBeenCalledOnce();
    expect(onStateChange).toHaveBeenCalledOnce();
    expect(service.getState()).toMatchObject({ status: 'error', canInstallUpdate: true });
    await service.quitAndInstall();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('does not quit when preparation fails and permits a later install retry', async () => {
    const beforeInstall = vi.fn().mockRejectedValueOnce(new Error('save failed')).mockResolvedValueOnce(undefined);
    const { service, autoUpdater, onStateChange } = setup({ beforeInstall });
    await downloadUpdate(service, autoUpdater);

    await expect(service.quitAndInstall()).rejects.toThrow('The update could not be installed.');

    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(onStateChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: 'error',
        errorMessage: 'The update could not be installed.',
        canInstallUpdate: true,
        canCheckForUpdates: false,
      }),
    );
    // A failure after preparation ends belongs to the service again.
    onStateChange.mockClear();
    autoUpdater.emit('error', Object.assign(new Error('cache full'), { code: 'ENOSPC' }));
    expect(onStateChange).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ errorMessage: 'There is not enough space for the update.', canInstallUpdate: true }),
    );
    await service.quitAndInstall();
    expect(beforeInstall).toHaveBeenCalledTimes(2);
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('reports a synchronous installer failure and keeps the downloaded update ready', async () => {
    const { service, autoUpdater } = setup();
    await downloadUpdate(service, autoUpdater);
    autoUpdater.quitAndInstall.mockImplementationOnce(() => {
      throw new Error('install failed');
    });

    await expect(service.quitAndInstall()).rejects.toThrow('The update could not be installed.');

    expect(service.getState()).toMatchObject({ status: 'error', canInstallUpdate: true });
    await expect(service.quitAndInstall()).resolves.toBeUndefined();
  });

  it('still reports the original installation failure when logging fails during shutdown', async () => {
    const log = vi.fn();
    const { service, autoUpdater, onStateChange } = setup({ log });
    await downloadUpdate(service, autoUpdater);
    const failure = Object.assign(new Error('Installer failed'), { code: 'ENOSPC' });
    autoUpdater.quitAndInstall.mockRejectedValueOnce(failure);
    log.mockImplementationOnce(() => {
      throw new Error('Logger stopped');
    });
    onStateChange.mockClear();

    await expect(service.quitAndInstall()).rejects.toThrow('There is not enough space for the update.');
    expect(onStateChange).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'error',
        errorMessage: 'There is not enough space for the update.',
        canInstallUpdate: true,
      }),
    );
  });

  it('completes state transitions even when an informational log cannot be written', async () => {
    const log = vi
      .fn()
      .mockRejectedValueOnce(new Error('Write failed'))
      .mockImplementation(() => {
        throw new Error('Log closed');
      });
    const { service, autoUpdater } = setup({ log });
    await service.checkForUpdates();
    autoUpdater.emit('checking-for-update');
    autoUpdater.emit('update-available', { version: '0.4.0' });
    expect(service.getState().status).toBe('available');
    autoUpdater.emit('update-downloaded', { version: '0.4.0' });
    expect(service.getState().canInstallUpdate).toBe(true);
  });

  it('rejects an emitted installer error even when the native install call returns normally', async () => {
    const log = vi.fn();
    const { service, autoUpdater, onStateChange } = setup({ log });
    await downloadUpdate(service, autoUpdater);
    onStateChange.mockClear();
    log.mockClear();
    const failure = new Error('installer could not start');
    autoUpdater.quitAndInstall.mockImplementationOnce(() => {
      autoUpdater.emit('error', failure);
    });

    await expect(service.quitAndInstall()).rejects.toThrow('The update could not be installed.');

    expect(service.getState()).toMatchObject({
      status: 'error',
      errorMessage: 'The update could not be installed.',
      canInstallUpdate: true,
      canCheckForUpdates: false,
    });
    expect(onStateChange).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledOnce();
    await expect(service.quitAndInstall()).resolves.toBeUndefined();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledTimes(2);
  });

  it('waits for an asynchronous installer and reports a later emitted rejection once', async () => {
    const { service, autoUpdater, onStateChange } = setup();
    await downloadUpdate(service, autoUpdater);
    onStateChange.mockClear();
    let finishLaunch!: () => void;
    const launchPending = new Promise<void>((resolve) => {
      finishLaunch = resolve;
    });
    const failure = new Error('process creation failed');
    autoUpdater.quitAndInstall.mockImplementationOnce(async () => {
      await launchPending;
      autoUpdater.emit('error', failure);
      throw failure;
    });
    const installation = service.quitAndInstall();
    let completed = false;
    const completion = installation.catch(() => {
      completed = true;
    });
    await vi.waitFor(() => expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce());
    expect(completed).toBe(false);

    finishLaunch();
    await expect(installation).rejects.toThrow('The update could not be installed.');
    await completion;

    expect(onStateChange).toHaveBeenCalledOnce();
    expect(service.getState().canInstallUpdate).toBe(true);
  });

  it('avoids checking again while automatic download is waiting for progress events', async () => {
    const { service, autoUpdater } = setup();
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdater.emit('update-available', { version: '0.4.0' });
    });

    await service.checkForUpdates();
    await service.checkForUpdates();

    expect(service.getState().status).toBe('available');
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
  });

  it('retries custom provider setup after failure', async () => {
    const { service, autoUpdater, loadAutoUpdater } = setup({ metadataNamespace: 'director' });
    autoUpdater.setFeedURL.mockImplementationOnce(() => {
      throw new Error('configuration failed');
    });

    expect((await service.checkForUpdates()).status).toBe('error');
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    await service.checkForUpdates();

    expect(loadAutoUpdater).toHaveBeenCalledTimes(2);
    expect(autoUpdater.setFeedURL).toHaveBeenCalledTimes(2);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
  });
});

describe('update state transitions and metadata', () => {
  afterEach(() => vi.useRealTimers());

  const emptyMetadata = {
    targetVersion: null,
    releaseName: null,
    releaseDate: null,
    releaseNotes: null,
    downloadPercent: null,
    transferredBytes: null,
    totalBytes: null,
    bytesPerSecond: null,
  };

  it.each([true, false])('publishes a complete initial state (packaged: %s)', (isPackaged) => {
    const { service, onStateChange } = setup({ isPackaged });
    const state = {
      ...emptyMetadata,
      status: isPackaged ? 'idle' : 'unsupported',
      currentVersion: '0.3.0',
      lastCheckedAt: null,
      errorMessage: isPackaged ? null : 'Auto-update is available only in packaged releases.',
      canCheckForUpdates: isPackaged,
      canInstallUpdate: false,
    };
    expect(service.getState()).toEqual(state);
    service.emitCurrentState();
    expect(onStateChange).toHaveBeenCalledExactlyOnceWith(state);
  });

  it.each(['unsupported', 'no-update', 'error', 'downloaded', 'install failure'])(
    'ignores late progress after %s without changing permissions or notifying observers',
    async (result) => {
      const { service, autoUpdater, onStateChange } = setup();
      if (result === 'unsupported') autoUpdater.checkForUpdates.mockResolvedValueOnce(null);
      await service.checkForUpdates();
      if (result === 'no-update') autoUpdater.emit('update-not-available');
      if (result === 'downloaded' || result === 'install failure')
        autoUpdater.emit('update-downloaded', { version: '0.4.0' });
      if (result === 'error' || result === 'install failure') autoUpdater.emit('error', new Error('offline'));
      const settled = service.getState();
      expect(settled.status).toBe(result === 'install failure' ? 'error' : result);

      onStateChange.mockClear();
      autoUpdater.emit('download-progress', { percent: 33, transferred: 1, total: 3, bytesPerSecond: 2 });

      expect(service.getState()).toBe(settled);
      expect(onStateChange).not.toHaveBeenCalled();
    },
  );

  it('keeps metadata and transfer measurements tied to the downloaded version', async () => {
    const { service, autoUpdater } = setup();
    await service.checkForUpdates();
    autoUpdater.emit('update-available', {
      version: '0.4.0',
      releaseName: 'First',
      releaseDate: '2026-01-02',
      releaseNotes: 'Old release notes',
    });
    autoUpdater.emit('download-progress', { percent: 30, transferred: 3, total: 10, bytesPerSecond: 2 });
    autoUpdater.emit('update-downloaded', { version: '0.5.0', releaseName: 'Second' });

    expect(service.getState()).toMatchObject({
      ...emptyMetadata,
      status: 'downloaded',
      targetVersion: '0.5.0',
      releaseName: 'Second',
      downloadPercent: 100,
      canInstallUpdate: true,
    });
  });

  it('keeps every published snapshot intact when a new release supersedes progress', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05Z'));
    const { service, autoUpdater } = setup({ onStateChange: Object.freeze });
    await service.checkForUpdates();
    autoUpdater.emit('update-available', { version: '0.4.0', releaseName: 'First' });
    autoUpdater.emit('download-progress', { percent: 30, transferred: 3, total: 10, bytesPerSecond: 2 });
    const progress = service.getState();
    vi.setSystemTime(new Date('2026-01-02T03:06:00Z'));
    autoUpdater.emit('update-available', { version: '0.5.0' });
    expect(service.getState()).toEqual({
      ...progress,
      ...emptyMetadata,
      status: 'available',
      targetVersion: '0.5.0',
      lastCheckedAt: '2026-01-02T03:06:00.000Z',
    });
    expect(progress).toMatchObject({
      status: 'downloading',
      targetVersion: '0.4.0',
      releaseName: 'First',
      downloadPercent: 30,
      lastCheckedAt: '2026-01-02T03:04:05.000Z',
    });
  });

  it('publishes both a requested check and the provider notification without advancing the check time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05Z'));
    const { service, autoUpdater, onStateChange } = setup();
    await service.checkForUpdates();
    autoUpdater.emit('update-not-available');
    const previous = service.getState();
    onStateChange.mockClear();
    vi.setSystemTime(new Date('2026-01-02T03:06:00Z'));
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdater.emit('checking-for-update');
    });
    await service.checkForUpdates();
    const checking = { ...previous, status: 'checking', canCheckForUpdates: false };
    expect(onStateChange.mock.calls).toEqual([[checking], [checking]]);
  });

  it('publishes progress, installation readiness and the no-update reset', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05Z'));
    const now = new Date().toISOString();
    const log = vi.fn();
    const { service, autoUpdater, onStateChange } = setup({ log });
    await service.checkForUpdates();
    autoUpdater.emit('checking-for-update');
    expect(service.getState()).toEqual({
      ...emptyMetadata,
      status: 'checking',
      currentVersion: '0.3.0',
      lastCheckedAt: null,
      errorMessage: null,
      canCheckForUpdates: false,
      canInstallUpdate: false,
    });
    expect(log).toHaveBeenLastCalledWith('info', 'Updater: checking for updates.');
    autoUpdater.emit('update-available', {
      version: '0.4.0',
      releaseName: 'Release',
      releaseDate: new Date('2026-01-01Z'),
      releaseNotes: ' Notes ',
    });
    const available = {
      ...emptyMetadata,
      status: 'available',
      currentVersion: '0.3.0',
      targetVersion: '0.4.0',
      releaseName: 'Release',
      releaseDate: '2026-01-01T00:00:00.000Z',
      releaseNotes: 'Notes',
      lastCheckedAt: now,
      errorMessage: null,
      canCheckForUpdates: false,
      canInstallUpdate: false,
    };
    expect(service.getState()).toEqual(available);
    expect(log).toHaveBeenLastCalledWith('info', 'Updater: update available (0.4.0).');
    autoUpdater.emit('download-progress', { percent: 25, transferred: 100, total: 400, bytesPerSecond: 50 });
    expect(service.getState()).toEqual({
      ...available,
      status: 'downloading',
      downloadPercent: 25,
      transferredBytes: 100,
      totalBytes: 400,
      bytesPerSecond: 50,
    });
    await service.checkForUpdates();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
    autoUpdater.emit('update-downloaded', { version: '0.4.0' });
    const downloaded = {
      ...available,
      status: 'downloaded',
      downloadPercent: 100,
      transferredBytes: 400,
      totalBytes: 400,
      bytesPerSecond: 50,
      canInstallUpdate: true,
    };
    expect(service.getState()).toEqual(downloaded);
    expect(log).toHaveBeenLastCalledWith('info', 'Updater: update downloaded (0.4.0).');
    expect(onStateChange).toHaveBeenLastCalledWith(downloaded);
    expect(await service.checkForUpdates()).toEqual(downloaded);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
    autoUpdater.emit('update-not-available');
    expect(service.getState()).toEqual({
      ...emptyMetadata,
      status: 'no-update',
      currentVersion: '0.3.0',
      lastCheckedAt: now,
      errorMessage: null,
      canCheckForUpdates: true,
      canInstallUpdate: false,
    });
    expect(log).toHaveBeenLastCalledWith('info', 'Updater: application is up to date.');
  });

  it.each([
    [undefined, null],
    [null, null],
    ['', null],
    ['  ', null],
    [' text ', 'text'],
    [{ note: 'ignored' }, null],
    [[], null],
    [[null, 12, {}, { note: 42, version: 42 }, { version: 'v1' }, { note: '' }, '  '], null],
    [
      [
        ' first ',
        { note: ' second ', version: ' v2 ' },
        { note: ' third ' },
        { note: ' fourth ', version: 2 },
        { note: ' fifth ', version: '' },
      ],
      'first\n\nv2\nsecond\n\nthird\n\nfourth\n\nfifth',
    ],
  ])('normalizes release notes %j', async (releaseNotes, expected) => {
    const { service, autoUpdater } = setup();
    await service.checkForUpdates();
    autoUpdater.emit('update-available', { version: '0.4.0', releaseNotes });
    expect(service.getState().releaseNotes).toBe(expected);
  });

  it.each([undefined, null, '', '  ', '2026-01-01'])('normalizes release date %j', async (releaseDate) => {
    const { service, autoUpdater } = setup();
    await service.checkForUpdates();
    autoUpdater.emit('update-available', { version: '0.4.0', releaseDate });
    expect(service.getState().releaseDate).toBe(releaseDate === '2026-01-01' ? releaseDate : null);
    expect(service.getState().releaseName).toBeNull();
  });

  it.each([
    [120, 100],
    [-5, 0],
  ])('keeps a reported download percentage of %d within the published range', async (percent, expected) => {
    const { service, autoUpdater } = setup();
    await service.checkForUpdates();
    autoUpdater.emit('download-progress', { percent, transferred: 5, total: 4, bytesPerSecond: 1 });
    expect(service.getState().downloadPercent).toBe(expected);
    expect(AppUpdateStateSchema.safeParse(service.getState()).success).toBe(true);
  });

  it('uses downloaded metadata when supplied and preserves transferred bytes without a total', async () => {
    const { service, autoUpdater } = setup();
    await service.checkForUpdates();
    autoUpdater.emit('download-progress', { percent: 10, transferred: 5, total: null, bytesPerSecond: 1 });
    autoUpdater.emit('update-downloaded', {
      version: '0.4.0',
      releaseName: 'Final',
      releaseDate: '2026-01-02',
      releaseNotes: 'Final notes',
    });
    expect(service.getState()).toMatchObject({
      releaseName: 'Final',
      releaseDate: '2026-01-02',
      releaseNotes: 'Final notes',
      transferredBytes: 5,
    });
  });

  it('keeps progress and installation state valid for an unknown size or a zero elapsed time', async () => {
    const { service, autoUpdater } = setup();
    await service.checkForUpdates();
    autoUpdater.emit('update-available', { version: '0.4.0', releaseDate: new Date(NaN) });
    autoUpdater.emit('download-progress', { percent: NaN, transferred: -1, total: Infinity, bytesPerSecond: Infinity });
    expect(AppUpdateStateSchema.parse(service.getState())).toMatchObject({
      status: 'downloading',
      releaseDate: null,
      downloadPercent: null,
      transferredBytes: null,
      totalBytes: null,
      bytesPerSecond: null,
    });
    autoUpdater.emit('download-progress', { percent: 0, transferred: 0, total: 10, bytesPerSecond: -2 });
    expect(service.getState()).toMatchObject({ downloadPercent: 0, transferredBytes: 0, bytesPerSecond: null });
    autoUpdater.emit('update-downloaded', { version: '0.4.0' });
    expect(AppUpdateStateSchema.parse(service.getState())).toMatchObject({ canInstallUpdate: true });
  });

  it.each([new Error('broken'), 'network error', new Error(' '), ' ', {}, null])(
    'reports check failures and clears stale progress (%j)',
    async (failure) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01Z'));
      const log = vi.fn();
      const { service, autoUpdater } = setup({ log });
      autoUpdater.checkForUpdates.mockRejectedValueOnce(failure);
      const expected = 'The update could not be completed.';
      expect(await service.checkForUpdates()).toEqual({
        ...emptyMetadata,
        status: 'error',
        currentVersion: '0.3.0',
        lastCheckedAt: '2026-01-01T00:00:00.000Z',
        errorMessage: expected,
        canCheckForUpdates: true,
        canInstallUpdate: false,
      });
      expect(log).toHaveBeenLastCalledWith('warn', 'Updater: failed to complete update operation.', {
        error: expected,
      });
      expect(await service.checkForUpdates()).toMatchObject({ status: 'checking', errorMessage: null });
    },
  );

  it('returns an already downloaded update even while the initiating check is still pending', async () => {
    const { service, autoUpdater } = setup();
    let finish!: () => void;
    autoUpdater.checkForUpdates.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const initiating = service.checkForUpdates();
    await vi.waitFor(() => expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce());
    autoUpdater.emit('update-downloaded', { version: '0.4.0' });

    const observed = vi.fn();
    const followUp = service.checkForUpdates().then(observed);
    await new Promise<void>((resolve) => setImmediate(resolve));
    try {
      expect(observed).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ status: 'downloaded', canInstallUpdate: true }),
      );
      expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
    } finally {
      finish();
      await Promise.all([initiating, followUp]);
    }
  });

  it('coalesces pending checks and attaches event handlers only once after retries', async () => {
    const { service, autoUpdater, loadAutoUpdater } = setup();
    let resolveCheck!: () => void;
    autoUpdater.checkForUpdates.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveCheck = resolve;
        }),
    );
    const first = service.checkForUpdates();
    const second = service.checkForUpdates();
    await vi.waitFor(() => expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce());
    resolveCheck();
    expect(await first).toEqual(await second);
    expect(await service.checkForUpdates()).toMatchObject({ status: 'checking' });
    autoUpdater.emit('update-not-available');
    await service.checkForUpdates();
    expect(loadAutoUpdater).toHaveBeenCalledOnce();
    expect(autoUpdater.listenerCount('update-available')).toBe(1);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('rejects unsupported custom feeds before checking and permits a loader retry', async () => {
    const brokenUpdater = new FakeAutoUpdater();
    Reflect.deleteProperty(brokenUpdater, 'setFeedURL');
    const loadAutoUpdater = vi
      .fn()
      .mockResolvedValueOnce({ autoUpdater: brokenUpdater })
      .mockRejectedValueOnce(new Error('load failed'));
    const { service } = setup({ metadataNamespace: 'vista', loadAutoUpdater });
    expect(await service.checkForUpdates()).toMatchObject({
      status: 'error',
      errorMessage: 'The updater does not support a custom update provider.',
    });
    expect(brokenUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(await service.checkForUpdates()).toMatchObject({
      status: 'error',
      errorMessage: 'The update could not be completed.',
    });
  });

  it('retries a loader that throws before returning a promise', async () => {
    const autoUpdater = new FakeAutoUpdater();
    const loadAutoUpdater = vi
      .fn<() => Promise<{ autoUpdater: AutoUpdaterLike }>>()
      .mockImplementationOnce(() => {
        throw new Error('load failed');
      })
      .mockResolvedValueOnce({ autoUpdater });
    const { service } = setup({ loadAutoUpdater });
    expect(await service.checkForUpdates()).toMatchObject({
      status: 'error',
      errorMessage: 'The update could not be completed.',
    });
    await service.checkForUpdates();
    expect(loadAutoUpdater).toHaveBeenCalledTimes(2);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
  });
});

describe('update operation boundaries', () => {
  it('waits for an update before installing and accepts an empty download result', async () => {
    const { service, autoUpdater } = setup();
    autoUpdater.checkForUpdates.mockResolvedValueOnce({ downloadPromise: null });
    expect(await service.checkForUpdates()).toMatchObject({ status: 'checking', canCheckForUpdates: false });
    await expect(service.quitAndInstall()).rejects.toThrow('No downloaded update is ready to install.');
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    autoUpdater.emit('update-not-available');
    autoUpdater.checkForUpdates.mockResolvedValueOnce({});
    expect(await service.checkForUpdates()).toMatchObject({ status: 'checking', errorMessage: null });
  });

  it.each(['12.34.56-rc.1', '1.2.3-rc'])('uses the release-candidate feed for %s', async (currentVersion) => {
    const { service, autoUpdater } = setup({ currentVersion });
    await service.checkForUpdates();
    expect(autoUpdater.setFeedURL).toHaveBeenCalledOnce();
  });

  it('allows notifications without a logging or state observer', async () => {
    const { service, autoUpdater } = setup({ onStateChange: undefined, log: undefined });
    await service.checkForUpdates();
    autoUpdater.emit('checking-for-update');
    expect(service.getState().status).toBe('checking');
  });

  it('reports a distinct installer rejection after an emitted error', async () => {
    const log = vi.fn();
    const { service, autoUpdater } = setup({ log });
    await downloadUpdate(service, autoUpdater);
    log.mockClear();
    autoUpdater.quitAndInstall.mockImplementationOnce(() => {
      autoUpdater.emit('error', new Error('native error'));
      throw Object.assign(new Error('launcher error'), { code: 'EACCES' });
    });
    await expect(service.quitAndInstall()).rejects.toThrow('The update files could not be accessed.');
    expect(log).toHaveBeenCalledTimes(2);
    expect(service.getState()).toMatchObject({
      errorMessage: 'The update files could not be accessed.',
      canInstallUpdate: true,
    });
  });
});
