// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

import { STAGED_CHECKSUM_MISMATCH } from './localDiagnostics';

/** Compare the staged executable against metadata held in memory since the download. */
export async function verifyStagedUpdate(file: string, expectedSha512: string): Promise<void> {
  const hash = createHash('sha512');
  // Reuse one block throughout verification, including a shorter final read.
  const buffer = Buffer.alloc(512 * 1024);
  const handle = await open(file, 'r');
  try {
    for (;;) {
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  const digest = hash.digest();
  if (digest.toString('base64') !== expectedSha512 && digest.toString('hex') !== expectedSha512) {
    throw new Error(STAGED_CHECKSUM_MISMATCH);
  }
}
