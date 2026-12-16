// SPDX-License-Identifier: MIT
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
 * Vista's main-process error log, `logs/error.log` in the data directory as in Lane. Each failure is one line with
 * its time. A file over 5 MB moves to `error.1.log` first, replacing the previous one. Writing is synchronous so the
 * line is stored before a failing process ends; a failure to write it is ignored.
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
