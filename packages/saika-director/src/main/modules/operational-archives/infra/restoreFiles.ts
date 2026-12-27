// SPDX-License-Identifier: Apache-2.0
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { z } from 'zod';

export const PENDING_RESTORE_DATABASE = 'saika.restore-pending.db';
export const PENDING_RESTORE_MARKER = 'saika.restore-pending.json';

const MAX_MARKER_BYTES = 64 * 1024;
const markerSchema = z.object({
  sourceFileName: z.string().min(1),
  stagedSha256: z.string().regex(/^[a-f0-9]{64}$/),
  schemaVersion: z.int(),
  stagedAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  recoveryCopyWillBeCreated: z.literal(true),
  pendingFileName: z.literal(PENDING_RESTORE_DATABASE),
});
export type RestoreMarker = z.infer<typeof markerSchema>;

export function regularFileExists(path: string): boolean {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats) return false;
  if (!stats.isFile() || stats.nlink !== 1) throw new Error('A restore path must be a single regular file');
  return true;
}

export function withRegularFile<T>(path: string, operation: (fd: number) => T): T {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stats = fstatSync(fd, { bigint: true });
    const current = lstatSync(path, { bigint: true });
    if (!stats.isFile() || stats.nlink !== 1n || current.dev !== stats.dev || current.ino !== stats.ino) {
      throw new Error('A restore path must be a single regular file');
    }
    return operation(fd);
  } finally {
    closeSync(fd);
  }
}

/** Startup, status and cancellation must accept exactly the same restore instruction. */
export function readRestoreMarkerSync(path: string): RestoreMarker | null {
  if (!regularFileExists(path)) return null;
  return withRegularFile(path, (fd) => {
    const { size } = fstatSync(fd);
    if (size > MAX_MARKER_BYTES) throw new Error('The pending database restore marker is too large');
    // Read at most one byte beyond the original length even if the file grows while open.
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) break;
      offset += count;
    }
    if (offset !== size) throw new Error('The pending database restore marker changed while reading');
    try {
      return markerSchema.parse(parseWireJson(bytes.subarray(0, size), MAX_MARKER_BYTES));
    } catch {
      // Startup and IPC errors can be logged. Do not include parser excerpts or validation input.
      throw new Error('The pending database restore marker is invalid');
    }
  });
}
