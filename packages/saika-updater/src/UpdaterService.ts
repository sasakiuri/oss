// SPDX-License-Identifier: Apache-2.0
import {
  configureAutoUpdater,
  loadPlatformUpdater,
  type AutoUpdaterLike,
  type AutoUpdaterModuleLoader,
} from './autoUpdater';
import type { UpdateMetadataNamespace } from './NamespacedGitHubProvider';
import type { AppUpdateStateDto } from './state';
import * as updates from './updateTransitions';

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
  private checkGeneration = 0;
  private installPromise: Promise<void> | null = null;
  private captureInstallError: ((error: Error) => void) | null = null;

  constructor(options: UpdaterServiceOptions) {
    this.options = options;
    this.isPackaged = options.isPackaged;
    this.currentVersion = options.currentVersion;
    this.loadAutoUpdater = options.loadAutoUpdater ?? (() => loadPlatformUpdater(options.autoInstallOnAppQuit));
    this.state = updates.initial(this.currentVersion, this.isPackaged);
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

    if (!this.state.canCheckForUpdates) {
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
    const generation = ++this.checkGeneration;
    const updater = await this.getAutoUpdater().catch((error: unknown) => {
      this.handleError(error);
      return null;
    });
    if (!updater) return this.state;
    this.setState(updates.checkRequested(this.state));
    try {
      const result = await updater.checkForUpdates();
      if (result === null) {
        this.setState(updates.unavailable(this.currentVersion));
      } else {
        // A cancelled download can reject without an error event. A previous
        // attempt can also settle after an error event has allowed a retry.
        void result?.downloadPromise?.catch((error: unknown) => {
          if (generation === this.checkGeneration && updates.isDownloadPending(this.state)) {
            this.handleError(error);
          }
        });
      }
    } catch (error) {
      // electron-updater emits the check error before rejecting with it.
      if (this.state.status !== 'error' || this.state.errorMessage !== toErrorMessage(error)) this.handleError(error);
    }
    return this.state;
  }

  private async install(autoUpdater: AutoUpdaterLike): Promise<void> {
    let preparing = true;
    let emittedError: Error | undefined;
    this.captureInstallError = (error) => {
      emittedError = error;
      // Recovery can only restart stopped services after any operator confirmation and shutdown.
      if (!preparing) this.handleError(error);
    };
    try {
      await this.options.beforeInstall?.();
      if (emittedError) throw emittedError;
      preparing = false;
      // Native installers may emit an error while returning normally from quitAndInstall.
      await autoUpdater.quitAndInstall(false, true);
      if (emittedError) throw emittedError;
    } catch (error) {
      if (preparing || !emittedError || error !== emittedError) {
        this.handleError(error);
      }
      throw error;
    } finally {
      this.captureInstallError = null;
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

  private async log(...args: Parameters<NonNullable<UpdaterServiceOptions['log']>>): Promise<void> {
    try {
      await this.options.log?.(...args);
    } catch {
      // Logging may already be unavailable during shutdown. State changes still drive install recovery.
    }
  }

  private attachEventHandlers(updater: AutoUpdaterLike): void {
    updater.on('checking-for-update', () => {
      void this.log('info', 'Updater: checking for updates.');
      this.setState(updates.checking(this.state));
    });

    updater.on('update-available', (info) => {
      void this.log('info', `Updater: update available (${info.version}).`);
      this.setState(updates.available(this.state, info, new Date().toISOString()));
    });

    updater.on('update-not-available', () => {
      void this.log('info', 'Updater: application is up to date.');
      this.setState(updates.upToDate(this.currentVersion, new Date().toISOString()));
    });

    updater.on('download-progress', (progress) => {
      if (!updates.isDownloadPending(this.state)) return;
      this.setState(updates.downloading(this.state, progress));
    });

    updater.on('update-downloaded', (info) => {
      void this.log('info', `Updater: update downloaded (${info.version}).`);
      this.setState(updates.downloaded(this.state, info, new Date().toISOString()));
    });

    updater.on('error', (error) => {
      if (this.captureInstallError) this.captureInstallError(error);
      else this.handleError(error);
    });
  }

  private handleError(error: unknown): void {
    const message = toErrorMessage(error);
    const canRetryInstall = this.state.canInstallUpdate;
    void this.log('warn', 'Updater: failed to complete update operation.', {
      error: message,
    });

    this.setState(
      updates.failed(this.state, {
        message,
        lastCheckedAt: new Date().toISOString(),
        canRetryInstall,
        isPackaged: this.isPackaged,
      }),
    );
  }

  private setState(nextState: AppUpdateStateDto): void {
    this.state = nextState;
    this.emitState();
  }

  private emitState(): void {
    this.options.onStateChange?.(this.state);
  }
}
