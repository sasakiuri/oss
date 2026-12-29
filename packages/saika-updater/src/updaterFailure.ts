// SPDX-License-Identifier: Apache-2.0
const noFeed = 'Update information is unavailable. Try again later.';
const unverified = 'The update could not be verified.';
const unreachable = 'The update server could not be reached.';
const inaccessible = 'The update files could not be accessed.';

const providerMessages: ReadonlyMap<string, string> = new Map([
  ['ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', noFeed],
  ['ERR_UPDATER_LATEST_VERSION_NOT_FOUND', noFeed],
  ['ERR_UPDATER_INVALID_RELEASE_FEED', noFeed],
  ['ERR_UPDATER_INVALID_UPDATE_INFO', noFeed],
  ['ERR_UPDATER_NO_PUBLISHED_VERSIONS', noFeed],
  ['ERR_UPDATER_INVALID_SIGNATURE', unverified],
  ['ERR_CHECKSUM_MISMATCH', unverified],
  ['ENOTFOUND', unreachable],
  ['ECONNREFUSED', unreachable],
  ['ECONNRESET', unreachable],
  ['ETIMEDOUT', unreachable],
  ['ENOSPC', 'There is not enough space for the update.'],
  ['EACCES', inaccessible],
  ['EPERM', inaccessible],
  ['EROFS', inaccessible],
]);

function providerFailure(error: Error): string | undefined {
  if ('statusCode' in error) {
    const status = error.statusCode;
    if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599)
      return `The update server returned HTTP ${status}.`;
  }
  if ('code' in error) {
    const code = error.code;
    if (typeof code === 'string') return providerMessages.get(code);
  }
  return undefined;
}

function localFailure(error: Error): string | undefined {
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
  return undefined;
}

/**
 * electron-updater exceptions can contain response bodies, cookies, signed URLs
 * and local paths. Never forward their text, stack or cause across the service
 * boundary. Even the first line of a download error may contain a credential.
 */
export function updaterFailureMessage(error: unknown, installing: boolean): string {
  const fallback = installing ? 'The update could not be installed.' : 'The update could not be completed.';
  if (!(error instanceof Error)) return fallback;
  return providerFailure(error) ?? localFailure(error) ?? fallback;
}
