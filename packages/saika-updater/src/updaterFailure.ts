// SPDX-License-Identifier: Apache-2.0
/**
 * electron-updater exceptions can contain response bodies, cookies, signed URLs
 * and local paths. Never forward their text, stack or cause across the service
 * boundary. Even the first line of a download error may contain a credential.
 */
export function updaterFailureMessage(error: unknown, installing: boolean): string {
  if (error instanceof Error) {
    if ('statusCode' in error) {
      const status = error.statusCode;
      if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) {
        return `The update server returned HTTP ${status}.`;
      }
    }
    if ('code' in error) {
      switch (error.code) {
        case 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND':
        case 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND':
        case 'ERR_UPDATER_INVALID_RELEASE_FEED':
        case 'ERR_UPDATER_INVALID_UPDATE_INFO':
        case 'ERR_UPDATER_NO_PUBLISHED_VERSIONS':
          return 'Update information is unavailable. Try again later.';
        case 'ERR_UPDATER_INVALID_SIGNATURE':
        case 'ERR_CHECKSUM_MISMATCH':
          return 'The update could not be verified.';
        case 'ENOTFOUND':
        case 'ECONNREFUSED':
        case 'ECONNRESET':
        case 'ETIMEDOUT':
          return 'The update server could not be reached.';
        case 'ENOSPC':
          return 'There is not enough space for the update.';
        case 'EACCES':
        case 'EPERM':
        case 'EROFS':
          return 'The update files could not be accessed.';
      }
    }
    // These local diagnostics and the native cancellation have no error code.
    const message = error.message;
    switch (message) {
      case 'cancelled':
        return 'The update was cancelled.';
      case 'The updater does not support a custom update provider.':
      case 'The staged update does not match the downloaded update checksum.':
        return message;
    }
    if (
      error instanceof AggregateError &&
      typeof message === 'string' &&
      message.startsWith('AppImage installation and restoration failed.')
    ) {
      return 'AppImage installation and restoration failed. Check the original AppImage and any adjacent .saika-update- backup folders.';
    }
  }
  return installing ? 'The update could not be installed.' : 'The update could not be completed.';
}
