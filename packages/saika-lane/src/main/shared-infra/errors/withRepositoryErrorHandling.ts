// SPDX-License-Identifier: Apache-2.0
import { ErrorCatalog, type ErrorCode } from './ErrorCatalog';
import { isDomainError } from './isDomainError';
import { toError } from './toError';

function storageUnavailable(error: unknown): boolean {
  if (isDomainError(error)) return error.code === 'STORAGE_FAULT' || storageUnavailable(error.cause);
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') return false;
  return /^(?:EACCES|EPERM|EROFS|ENOSPC|EDQUOT|EIO|SQLITE_(?:PERM|READONLY|IOERR|FULL|CANTOPEN)(?:_\w+)?)$/.test(
    error.code,
  );
}

/**
 * Common try-catch wrapper for the repository layer.
 *
 * Executes an async function and, if an exception occurs, wraps it with ErrorCatalog.createError and rethrows.
 */
export async function withRepositoryErrorHandling<T>(
  fn: () => Promise<T>,
  errorCode: ErrorCode,
  metadata?: Record<string, unknown>,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw ErrorCatalog.createError(storageUnavailable(error) ? 'STORAGE_FAULT' : errorCode, metadata, toError(error));
  }
}
