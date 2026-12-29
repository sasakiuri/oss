// SPDX-License-Identifier: Apache-2.0
import type { AppUpdater as ElectronAppUpdater } from 'electron-updater';

import { UNSUPPORTED_PROVIDER } from './localDiagnostics';
import type { UpdateMetadataNamespace } from './NamespacedGitHubProvider';
import type { UpdateInfoLike } from './releaseInfo';
import type { ProgressInfoLike } from './updateTransitions';

export interface AutoUpdaterLike {
  logger?: ElectronAppUpdater['logger'];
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
    process.platform === 'win32' &&
    loaded.autoUpdater instanceof loaded.NsisUpdater
  ) {
    const { SafeNsisUpdater } = await import('./SafeNsisUpdater');
    return { autoUpdater: new SafeNsisUpdater() };
  }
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
  // The built-in logger writes raw URLs and error stacks to the console.
  // UpdaterService reports a safe description through the application's logger.
  if ('logger' in updater) updater.logger = null;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = options.autoInstallOnAppQuit ?? true;
  updater.allowDowngrade = false;
  // Match the first SemVer prerelease identifier. Build metadata after + can itself contain hyphens.
  const channel = /^v?\d+\.\d+\.\d+-([^.+]+)/.exec(options.currentVersion)?.[1];
  updater.allowPrerelease = channel !== undefined;
  if (options.metadataNamespace || channel === 'rc') {
    if (!updater.setFeedURL) throw new Error(UNSUPPORTED_PROVIDER);
    const { NamespacedGitHubProvider } = await import('./NamespacedGitHubProvider');
    updater.setFeedURL({
      provider: 'custom',
      updateProvider: NamespacedGitHubProvider,
      metadataNamespace: options.metadataNamespace,
    });
  }
}
