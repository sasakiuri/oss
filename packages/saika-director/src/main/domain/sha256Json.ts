// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

/** Hex SHA-256 of `JSON.stringify(value)`. Stored revisions and digests depend on these exact bytes. */
export function sha256Json(value: unknown): string {
  return sha256Hex(JSON.stringify(value));
}

/** Hex SHA-256 of a text as stored, for documents kept as their JSON text. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
