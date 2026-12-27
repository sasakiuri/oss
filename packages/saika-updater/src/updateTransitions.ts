// SPDX-License-Identifier: Apache-2.0
import { releaseMetadata, type UpdateInfoLike } from './releaseInfo';
import type { AppUpdateStateDto } from './state';

export interface ProgressInfoLike {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

const DEFAULT_UNSUPPORTED_MESSAGE = 'Auto-update is available only in packaged releases.';

const NO_RELEASE = {
  targetVersion: null,
  releaseName: null,
  releaseDate: null,
  releaseNotes: null,
} as const;

const NO_DOWNLOAD_PROGRESS = {
  downloadPercent: null,
  transferredBytes: null,
  totalBytes: null,
  bytesPerSecond: null,
} as const;

function nonNegativeMeasurement(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function initial(currentVersion: string, isPackaged: boolean): AppUpdateStateDto {
  return {
    status: isPackaged ? 'idle' : 'unsupported',
    currentVersion,
    ...NO_RELEASE,
    ...NO_DOWNLOAD_PROGRESS,
    lastCheckedAt: null,
    errorMessage: isPackaged ? null : DEFAULT_UNSUPPORTED_MESSAGE,
    canCheckForUpdates: isPackaged,
    canInstallUpdate: false,
  };
}

export function unavailable(currentVersion: string): AppUpdateStateDto {
  return {
    ...initial(currentVersion, false),
    errorMessage: 'Auto-update is not available for this installation.',
  };
}

function phase(
  state: AppUpdateStateDto,
  status: 'checking' | 'available' | 'downloading' | 'downloaded',
  details: Partial<
    Pick<AppUpdateStateDto, keyof typeof NO_RELEASE | keyof typeof NO_DOWNLOAD_PROGRESS | 'lastCheckedAt'>
  > = {},
): AppUpdateStateDto {
  return {
    ...state,
    ...details,
    status,
    errorMessage: null,
    canCheckForUpdates: false,
    canInstallUpdate: status === 'downloaded',
  };
}

// Only a new request clears the previous release. The provider also announces
// an in-flight check, which must keep the last completed check time.
export function checkRequested(state: AppUpdateStateDto): AppUpdateStateDto {
  return phase(state, 'checking', { ...NO_RELEASE, ...NO_DOWNLOAD_PROGRESS });
}

export function checking(state: AppUpdateStateDto): AppUpdateStateDto {
  return phase(state, 'checking');
}

export function available(state: AppUpdateStateDto, info: UpdateInfoLike, lastCheckedAt: string): AppUpdateStateDto {
  return phase(state, 'available', {
    ...releaseMetadata(info),
    ...NO_DOWNLOAD_PROGRESS,
    lastCheckedAt,
  });
}

export function upToDate(currentVersion: string, lastCheckedAt: string): AppUpdateStateDto {
  return { ...initial(currentVersion, true), status: 'no-update', lastCheckedAt };
}

/** A late progress report or rejection cannot restart a settled download. */
export function isDownloadPending({ status }: AppUpdateStateDto): boolean {
  return status === 'checking' || status === 'available' || status === 'downloading';
}

export function downloading(state: AppUpdateStateDto, progress: ProgressInfoLike): AppUpdateStateDto {
  return phase(state, 'downloading', {
    downloadPercent: Number.isFinite(progress.percent) ? Math.min(100, Math.max(0, progress.percent)) : null,
    transferredBytes: nonNegativeMeasurement(progress.transferred),
    totalBytes: nonNegativeMeasurement(progress.total),
    bytesPerSecond: nonNegativeMeasurement(progress.bytesPerSecond),
  });
}

export function downloaded(state: AppUpdateStateDto, info: UpdateInfoLike, lastCheckedAt: string): AppUpdateStateDto {
  // A provider can report progress before announcing a version.
  const previous = state.targetVersion === null || state.targetVersion === info.version ? state : undefined;
  return phase(state, 'downloaded', {
    ...releaseMetadata(info, previous),
    downloadPercent: 100,
    transferredBytes: previous?.totalBytes ?? previous?.transferredBytes ?? null,
    totalBytes: previous?.totalBytes ?? null,
    bytesPerSecond: previous?.bytesPerSecond ?? null,
    lastCheckedAt,
  });
}

export function failed(
  state: AppUpdateStateDto,
  failure: { message: string; lastCheckedAt: string; canRetryInstall: boolean; isPackaged: boolean },
): AppUpdateStateDto {
  return {
    ...state,
    status: 'error',
    ...NO_DOWNLOAD_PROGRESS,
    lastCheckedAt: failure.lastCheckedAt,
    errorMessage: failure.message,
    canCheckForUpdates: failure.isPackaged && !failure.canRetryInstall,
    canInstallUpdate: failure.canRetryInstall,
  };
}
