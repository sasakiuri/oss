// SPDX-License-Identifier: Apache-2.0
import type { AppUpdater as ElectronAppUpdater } from 'electron-updater';

import type { UpdateMetadataNamespace } from './NamespacedGitHubProvider';
import type { UpdateInfoLike } from './releaseInfo';

interface ProgressInfoLike {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface AutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  on(event: 'checking-for-update', listener: () => void): this;
  on(event: 'update-available', listener: (info: UpdateInfoLike) => void): this;
  on(event: 'update-not-available', listener: (info: UpdateInfoLike) => void): this;
  on(event: 'download-progress', listener: (progress: ProgressInfoLike) => void): this;
  on(event: 'update-downloaded', listener: (info: UpdateInfoLike) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  setFeedURL?(options: Parameters<ElectronAppUpdater['setFeedURL']>[0]): void;
  checkForUpdates(): Promise<{ downloadPromise?: Promise<unknown> | null } | null | void>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void | Promise<void>;
}

export type AutoUpdaterModuleLoader = () => Promise<{ autoUpdater: AutoUpdaterLike }>;

interface FeedOptions {
  currentVersion: string;
  autoInstallOnAppQuit?: boolean;
  metadataNamespace?: UpdateMetadataNamespace;
}

export async function loadPlatformUpdater(autoInstallOnAppQuit?: boolean): ReturnType<AutoUpdaterModuleLoader> {
  const loaded = await import('electron-updater');
  if (
    autoInstallOnAppQuit === false &&
    process.platform === 'linux' &&
    loaded.autoUpdater instanceof loaded.AppImageUpdater
  ) {
    const { SafeAppImageUpdater } = await import('./SafeAppImageUpdater');
    return { autoUpdater: new SafeAppImageUpdater() };
  }
  return loaded;
}

export async function configureAutoUpdater(updater: AutoUpdaterLike, options: FeedOptions): Promise<void> {
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = options.autoInstallOnAppQuit ?? true;
  updater.allowDowngrade = false;
  updater.allowPrerelease = options.currentVersion.includes('-');
  if (options.metadataNamespace || /^\d+\.\d+\.\d+-rc(?:\.|$)/.test(options.currentVersion)) {
    if (!updater.setFeedURL) throw new Error('The updater does not support a custom update provider.');
    const { NamespacedGitHubProvider } = await import('./NamespacedGitHubProvider');
    updater.setFeedURL({
      provider: 'custom',
      updateProvider: NamespacedGitHubProvider,
      metadataNamespace: options.metadataNamespace,
    });
  }
}
