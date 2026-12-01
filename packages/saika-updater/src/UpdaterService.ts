// SPDX-License-Identifier: MIT
import {
  configureAutoUpdater,
  loadPlatformUpdater,
  type AutoUpdaterLike,
  type AutoUpdaterModuleLoader,
} from './autoUpdater';
import type { UpdateMetadataNamespace } from './NamespacedGitHubProvider';
import { releaseMetadata } from './releaseInfo';
import type { AppUpdateStateDto } from './state';

export interface UpdaterServiceOptions {
  isPackaged: boolean;
  currentVersion: string;
  onStateChange?: (state: AppUpdateStateDto) => void;
  log?: (level: 'info' | 'warn', message: string, details?: { error: string }) => void;
  beforeInstall?: () => void | Promise<void>;
  autoInstallOnAppQuit?: boolean;
  metadataNamespace?: UpdateMetadataNamespace;
  loadAutoUpdater?: AutoUpdaterModuleLoader;
}

const DEFAULT_UNSUPPORTED_MESSAGE = 'Auto-update is available only in packaged releases.';

const NO_DOWNLOAD_PROGRESS = {
  downloadPercent: null,
  transferredBytes: null,
  totalBytes: null,
  bytesPerSecond: null,
} as const;

function createInitialState(currentVersion: string, isPackaged: boolean): AppUpdateStateDto {
  return {
    status: isPackaged ? 'idle' : 'unsupported',
    currentVersion,
    targetVersion: null,
    releaseName: null,
    releaseDate: null,
    releaseNotes: null,
    ...NO_DOWNLOAD_PROGRESS,
    lastCheckedAt: null,
    errorMessage: isPackaged ? null : DEFAULT_UNSUPPORTED_MESSAGE,
    canCheckForUpdates: isPackaged,
    canInstallUpdate: false,
  };
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message;
  }

  if (typeof error === 'string' && error.trim() !== '') {
    return error;
  }

  return 'Unknown updater error';
}

export class UpdaterService {
  private readonly options: UpdaterServiceOptions;
  private readonly isPackaged: boolean;
  private readonly loadAutoUpdater: AutoUpdaterModuleLoader;
  private readonly currentVersion: string;

  private state: AppUpdateStateDto;
  private autoUpdater: AutoUpdaterLike | null = null;
  private checkPromise: Promise<AppUpdateStateDto> | null = null;
  private installPromise: Promise<void> | null = null;
  private captureInstallError: ((error: Error) => void) | null = null;

  constructor(options: UpdaterServiceOptions) {
    this.options = options;
    this.isPackaged = options.isPackaged;
    this.currentVersion = options.currentVersion;
    this.loadAutoUpdater = options.loadAutoUpdater ?? (() => loadPlatformUpdater(options.autoInstallOnAppQuit));
    this.state = createInitialState(this.currentVersion, this.isPackaged);
  }

  getState(): AppUpdateStateDto {
    return this.state;
  }

  emitCurrentState(): void {
    this.emitState();
  }

  async checkForUpdates(): Promise<AppUpdateStateDto> {
    if (!this.isPackaged || this.state.status === 'unsupported') {
      this.emitState();
      return this.state;
    }

    if (this.state.canInstallUpdate) {
      return this.state;
    }

    if (this.checkPromise) {
      return this.checkPromise;
    }

    if (this.state.status === 'checking' || this.state.status === 'available' || this.state.status === 'downloading') {
      return this.state;
    }

    this.checkPromise = this.check();
    try {
      return await this.checkPromise;
    } finally {
      this.checkPromise = null;
    }
  }

  async quitAndInstall(): Promise<void> {
    if (!this.autoUpdater || !this.state.canInstallUpdate) {
      throw new Error('No downloaded update is ready to install.');
    }

    if (this.installPromise) {
      return this.installPromise;
    }

    this.installPromise = this.install(this.autoUpdater);
    try {
      await this.installPromise;
    } finally {
      this.installPromise = null;
    }
  }

  private async check(): Promise<AppUpdateStateDto> {
    const updater = await this.getAutoUpdater().catch((error: unknown) => {
      this.handleError(error);
      return null;
    });
    if (!updater) return this.state;
    this.setState({
      ...this.state,
      status: 'checking',
      errorMessage: null,
      canCheckForUpdates: false,
      canInstallUpdate: false,
      ...NO_DOWNLOAD_PROGRESS,
    });
    try {
      const result = await updater.checkForUpdates();
      if (result === null) {
        this.setState({
          ...createInitialState(this.currentVersion, false),
          errorMessage: 'Auto-update is not available for this installation.',
        });
      } else {
        // Download failures also emit the error event used to update the application state.
        void result?.downloadPromise?.catch(() => undefined);
      }
    } catch (error) {
      this.handleError(error);
    }
    return this.state;
  }

  private async install(autoUpdater: AutoUpdaterLike): Promise<void> {
    let emittedError: Error | undefined;
    try {
      await this.options.beforeInstall?.();
      // Native installers may emit an error while returning normally from quitAndInstall.
      this.captureInstallError = (error) => {
        emittedError = error;
      };
      try {
        await autoUpdater.quitAndInstall(false, true);
      } finally {
        this.captureInstallError = null;
      }
      if (emittedError) {
        throw emittedError;
      }
    } catch (error) {
      if (!emittedError || error !== emittedError) {
        this.handleError(error);
      }
      throw error;
    }
  }

  /** Only the active check initializes the updater. A failed load or feed setup can be retried. */
  private async getAutoUpdater(): Promise<AutoUpdaterLike> {
    if (this.autoUpdater) return this.autoUpdater;
    const { autoUpdater } = await this.loadAutoUpdater();
    await configureAutoUpdater(autoUpdater, {
      currentVersion: this.currentVersion,
      autoInstallOnAppQuit: this.options.autoInstallOnAppQuit,
      metadataNamespace: this.options.metadataNamespace,
    });
    this.attachEventHandlers(autoUpdater);
    this.autoUpdater = autoUpdater;
    return autoUpdater;
  }

  private attachEventHandlers(updater: AutoUpdaterLike): void {
    updater.on('checking-for-update', () => {
      this.options.log?.('info', 'Updater: checking for updates.');
      this.setState({
        ...this.state,
        status: 'checking',
        errorMessage: null,
        canCheckForUpdates: false,
        canInstallUpdate: false,
      });
    });

    updater.on('update-available', (info) => {
      this.options.log?.('info', `Updater: update available (${info.version}).`);
      this.setState({
        ...this.state,
        status: 'available',
        ...releaseMetadata(info),
        ...NO_DOWNLOAD_PROGRESS,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
        canCheckForUpdates: false,
        canInstallUpdate: false,
      });
    });

    updater.on('update-not-available', () => {
      this.options.log?.('info', 'Updater: application is up to date.');
      this.setState({
        ...createInitialState(this.currentVersion, true),
        status: 'no-update',
        lastCheckedAt: new Date().toISOString(),
      });
    });

    updater.on('download-progress', (progress) => {
      this.setState({
        ...this.state,
        status: 'downloading',
        downloadPercent: Math.min(100, Math.max(0, progress.percent)),
        transferredBytes: progress.transferred,
        totalBytes: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
        errorMessage: null,
        canCheckForUpdates: false,
        canInstallUpdate: false,
      });
    });

    updater.on('update-downloaded', (info) => {
      this.options.log?.('info', `Updater: update downloaded (${info.version}).`);
      this.setState({
        ...this.state,
        status: 'downloaded',
        ...releaseMetadata(info, this.state),
        downloadPercent: 100,
        transferredBytes: this.state.totalBytes ?? this.state.transferredBytes,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
        canCheckForUpdates: false,
        canInstallUpdate: true,
      });
    });

    updater.on('error', (error) => {
      this.captureInstallError?.(error);
      this.handleError(error);
    });
  }

  private handleError(error: unknown): void {
    const message = toErrorMessage(error);
    const canRetryInstall = this.state.canInstallUpdate;
    this.options.log?.('warn', 'Updater: failed to complete update operation.', {
      error: message,
    });

    this.setState({
      ...this.state,
      status: 'error',
      ...NO_DOWNLOAD_PROGRESS,
      lastCheckedAt: new Date().toISOString(),
      errorMessage: message,
      canCheckForUpdates: this.isPackaged && !canRetryInstall,
      canInstallUpdate: canRetryInstall,
    });
  }

  private setState(nextState: AppUpdateStateDto): void {
    this.state = nextState;
    this.emitState();
  }

  private emitState(): void {
    this.options.onStateChange?.(this.state);
  }
}
