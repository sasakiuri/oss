// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { closeSync, openSync, readSync } from 'node:fs';

// Opening and closing the main file outside SQLite in its process can drop that process's POSIX locks.
const file = openSync(process.argv[2], 'r');
try {
  const header = Buffer.alloc(100);
  const count = readSync(file, header, 0, header.length, 0);
  process.stdout.write(header.subarray(0, count));
} finally {
  closeSync(file);
}
