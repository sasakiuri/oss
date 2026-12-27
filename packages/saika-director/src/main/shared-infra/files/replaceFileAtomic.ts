// SPDX-License-Identifier: Apache-2.0
import { lstat, open, rename, unlink } from 'node:fs/promises';

/**
 * Keeps the previous destination until the move and optional commit (e.g. publishing a restore marker)
 * both succeed. Callers that pair files must serialize access for the duration of the operation.
 */
export async function replaceFileAtomic(
  source: string,
  destination: string,
  commit?: () => Promise<void>,
): Promise<void> {
  const displaced = `${destination}.previous-${crypto.randomUUID()}`;
  const hadDestination = await displaceFile(destination, displaced);
  let installed = false;
  try {
    await rename(source, destination);
    installed = true;
    if (commit) await commit();
  } catch (error) {
    try {
      if (hadDestination) await rename(displaced, destination);
      else if (installed) await unlink(destination);
    } catch (rollbackError) {
      const recovery = hadDestination ? `Previous file retained at ${displaced}` : `Uncommitted file at ${destination}`;
      throw new AggregateError([error, rollbackError], `File replacement and rollback failed. ${recovery}`);
    }
    throw error;
  }
  // The replacement is already committed. A failed cleanup must not report the write as failed or overwrite the
  // new file; the displaced copy stays behind as a recoverable artifact.
  if (hadDestination) await unlink(displaced).catch(() => undefined);
}

async function displaceFile(destination: string, displaced: string): Promise<boolean> {
  const entry = await lstat(destination).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (!entry) return false;
  if (!entry.isFile()) throw new Error('The replacement destination must be a regular file');

  // A rename alone can overwrite a recovery copy. Reserve our own rollback path first.
  const handle = await open(displaced, 'wx', 0o600);
  try {
    await handle.close();
    await rename(destination, displaced);
    return true;
  } catch (error) {
    await unlink(displaced).catch(() => undefined);
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
