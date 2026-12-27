// SPDX-License-Identifier: Apache-2.0
import { renameSync } from 'node:fs';
import { open, unlink } from 'node:fs/promises';

import { replaceFileAtomic } from './replaceFileAtomic';

export type FileCommitGuard = (replaceFile: () => void) => void;

/**
 * Writes a temporary file next to the destination and moves it over the destination. The file is created
 * with `mode` (owner-only by default; 0o666 follows the process umask like a plain write).
 */
export async function writeFileAtomic(
  destination: string,
  content: string | Uint8Array,
  mode: number = 0o600,
  commit?: FileCommitGuard,
): Promise<void> {
  const temporary = `${destination}.partial-${crypto.randomUUID()}`;
  const handle = await open(temporary, 'wx', mode);
  try {
    try {
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
    // A checked export only holds the database write lock across the same-directory rename.
    if (commit) commit(() => renameSync(temporary, destination));
    else await replaceFileAtomic(temporary, destination);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}
