// SPDX-License-Identifier: Apache-2.0
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function prepareLogDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw new Error('Expected a log directory without links');
}

/** Open one append-only descriptor. The caller owns it, including when a rotation reopens a stream. */
export function openPrivateLog(file: string): number {
  prepareLogDirectory(dirname(file));
  const entry = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (entry && (!entry.isFile() || entry.nlink !== 1n)) throw new Error('Expected a single regular log file');
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(file, entry ? flags : flags | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || (entry && (entry.dev !== stat.dev || entry.ino !== stat.ino)))
      throw new Error('The log file changed while opening');
    const privateMode = stat.mode & 0o600n;
    if (process.platform !== 'win32' && (stat.mode & 0o7777n) !== privateMode) fchmodSync(fd, Number(privateMode));
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Prepare the current file before a logger decides whether to rotate it. */
export function privateLogSize(file: string): number {
  const fd = openPrivateLog(file);
  try {
    return fstatSync(fd).size;
  } finally {
    closeSync(fd);
  }
}

/** A CSV header and its first record must refer to the same open file. */
export function appendPrivateLog(file: string, line: string, header = ''): void {
  const fd = openPrivateLog(file);
  try {
    writeFileSync(fd, header && fstatSync(fd).size === 0 ? header + line : line);
  } finally {
    closeSync(fd);
  }
}
