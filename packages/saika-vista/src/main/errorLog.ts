// SPDX-License-Identifier: Apache-2.0
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 5 * 1024 * 1024;

const sizeOf = (file: string): number => {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
};

/**
 * Append a timestamped failure to `logs/error.log` in Vista's data directory.
 * A stack trace may span several lines. Before each write, a log over 5 MiB
 * replaces `error.1.log`. Writes are synchronous so they can finish before
 * the process exits. Logging failures are ignored.
 */
export function errorLog(dataDirectory: string): (message: string, error: unknown) => void {
  const directory = join(dataDirectory, 'logs');
  const file = join(directory, 'error.log');
  return (message, error) => {
    try {
      mkdirSync(directory, { recursive: true });
      if (sizeOf(file) > MAX_BYTES) renameSync(file, join(directory, 'error.1.log'));
      const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
      appendFileSync(file, `${new Date().toISOString()} ${message}: ${detail}\n`);
    } catch {
      // The log only helps a later analysis; it must not add a failure of its own.
    }
  };
}
