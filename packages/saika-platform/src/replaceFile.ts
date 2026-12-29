// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Pauses between rename attempts while Windows holds the new file (antivirus, indexer); 150 ms in total. */
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80] as const;
const TRANSIENT_RENAME_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);

export interface ReplaceFileOptions {
  /** Permissions of the new file. Without it, the file keeps the permissions of the file it replaces. */
  mode?: number;
}

/**
 * The file holds the new content. `durable: false` reports that the directory entry of the replacement could not be
 * flushed, so the replacement may not survive a power loss.
 */
export type ReplaceFileResult = { durable: true } | { durable: false; error: unknown };

function renameRetryDelay(error: unknown, attempt: number): number | undefined {
  const code = (error as NodeJS.ErrnoException).code;
  if (process.platform !== 'win32' || !code || !TRANSIENT_RENAME_ERRORS.has(code)) return undefined;
  return RENAME_RETRY_DELAYS_MS[attempt];
}

function temporaryPath(path: string): string {
  return `${path}.${randomUUID()}.tmp`;
}

function previousMode(mode: number | undefined): number | undefined {
  return mode === undefined ? undefined : mode & 0o7777;
}

async function openTemporary(path: string, temporary: string, mode: number | undefined) {
  let keptMode: number | undefined;
  if (mode === undefined) {
    try {
      keptMode = previousMode((await stat(path)).mode);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return { handle: await open(temporary, 'wx', keptMode ?? mode), keptMode };
}

/**
 * Writes and flushes `content` next to `path`, then replaces the file in one rename. If replacement fails,
 * the original stays in place. Cleanup of our temporary file is best effort and preserves the original error.
 * On Windows, a rename refused by another process holding the file is retried briefly. On POSIX, the result
 * reports any error flushing the directory after replacement.
 */
export async function replaceFile(
  path: string,
  content: string | Uint8Array,
  options: ReplaceFileOptions = {},
): Promise<ReplaceFileResult> {
  const directory = dirname(path);
  const temporary = temporaryPath(path);
  const { mode } = options;
  // Repeated saves normally have a directory. If we need to create it, recheck
  // the target permissions in case another writer got there first.
  const create = () => openTemporary(path, temporary, mode);
  const { handle, keptMode } = await create().catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    await mkdir(directory, { recursive: true });
    return create();
  });
  // Cleanup owns this path only after exclusive creation succeeds.
  try {
    try {
      if (keptMode !== undefined) await handle.chmod(keptMode);
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temporary, path);
        break;
      } catch (error) {
        const delay = renameRetryDelay(error, attempt);
        if (delay === undefined) throw error;
        await sleep(delay);
      }
    }
  } catch (error) {
    // Report the write failure; a temporary file that cannot be removed is left for inspection.
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  // POSIX directory sync makes the rename durable; Windows does not support it.
  if (process.platform === 'win32') return { durable: true };
  try {
    const handle = await open(directory, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    return { durable: true };
  } catch (error) {
    return { durable: false, error };
  }
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/** {@link replaceFile} for callers that must finish before returning, such as settings read at startup. */
export function replaceFileSync(
  path: string,
  content: string | Uint8Array,
  options: ReplaceFileOptions = {},
): ReplaceFileResult {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const temporary = temporaryPath(path);
  const keptMode =
    options.mode === undefined ? previousMode(statSync(path, { throwIfNoEntry: false })?.mode) : undefined;
  const descriptor = openSync(temporary, 'wx', keptMode ?? options.mode);
  try {
    try {
      if (keptMode !== undefined) fchmodSync(descriptor, keptMode);
      writeFileSync(descriptor, content);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(temporary, path);
        break;
      } catch (error) {
        const delay = renameRetryDelay(error, attempt);
        if (delay === undefined) throw error;
        sleepSync(delay);
      }
    }
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Report the write failure; a temporary file that cannot be removed is left for inspection.
    }
    throw error;
  }
  if (process.platform === 'win32') return { durable: true };
  try {
    const descriptor = openSync(directory, 'r');
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    return { durable: true };
  } catch (error) {
    return { durable: false, error };
  }
}
