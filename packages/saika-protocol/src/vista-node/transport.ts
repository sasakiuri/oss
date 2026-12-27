// SPDX-License-Identifier: Apache-2.0
import type { IncomingMessage } from 'node:http';

import { VISTA_API_BASE_PATH } from '../Vista';

export const IDENTITY_PATH = `${VISTA_API_BASE_PATH}/identity`;
export const SECURE_PATH = `${VISTA_API_BASE_PATH}/secure`;
export const MAX_BYTES = 16 * 1024 * 1024;
export const TIMEOUT_MS = 3000;
export const MAX_IDENTITY_BYTES = 8192;

export async function readBounded(stream: IncomingMessage, limit = MAX_BYTES): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    length += buffer.length;
    if (length > limit) throw new Error('Vista message exceeds size limit');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}
