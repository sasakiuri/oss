// SPDX-License-Identifier: Apache-2.0
import { VISTA_API_BASE_PATH } from '../Vista';

export const IDENTITY_PATH = `${VISTA_API_BASE_PATH}/identity`;
export const SECURE_PATH = `${VISTA_API_BASE_PATH}/secure`;
export const MAX_BYTES = 16 * 1024 * 1024;
export const TIMEOUT_MS = 3000;
export const MAX_IDENTITY_BYTES = 8192;

// Each decode is synchronous and non-streaming, including for a split HTTP body.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The listener shares a budget across simultaneous reads, in addition to the per-message limit. */
export async function readBounded(
  stream: AsyncIterable<string | Uint8Array>,
  limit = MAX_BYTES,
  budget?: { remaining: number },
): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buffer.length > limit - length || (budget && buffer.length > budget.remaining)) {
        throw new Error('Vista message exceeds size limit');
      }
      if (budget) budget.remaining -= buffer.length;
      length += buffer.length;
      chunks.push(buffer);
    }
    return utf8.decode(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, length));
  } finally {
    if (budget) budget.remaining += length;
  }
}
