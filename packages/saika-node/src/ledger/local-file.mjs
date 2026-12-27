// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

/**
 * An operator can rotate a file by replacing it. Check and read the same open descriptor.
 * Never wait for a pipe, and read at most one extra byte to detect growth after the size check.
 * @param {string} filename
 * @param {number} limit
 */
export function readBoundedFile(filename, limit) {
  const file = openSync(filename, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.size > limit) throw new SyntaxError('Expected a regular file within the size limit.');
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(file, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw new SyntaxError('The local file changed while reading.');
    return buffer.subarray(0, length);
  } finally {
    closeSync(file);
  }
}

/** Match the office desk limit for each local certificate, CA bundle or key.
 * @param {string} filename
 */
export function readKeyMaterial(filename) {
  return readBoundedFile(filename, 1024 * 1024);
}
