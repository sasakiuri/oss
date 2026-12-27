// SPDX-License-Identifier: Apache-2.0
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync } from 'node:fs';

const sidecars = ['-wal', '-shm', '-journal'];

function existingFile(path: string) {
  const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!entry) return undefined;
  if (!entry.isFile() || entry.nlink !== 1n) throw new Error('SQLite requires a single regular file at each path');
  return { path, entry };
}

/**
 * Call before opening the application's first SQLite connection. SQLite creates WAL and shared-memory
 * files using the database's permissions. A later chmod of the main file alone would leave both exposed.
 */
export function prepareSqliteFiles(path: string): void {
  if (path === ':memory:' || path === '') return;
  if (path !== path.trim()) throw new Error('SQLite paths must not contain surrounding whitespace');
  const database = existingFile(path);
  const companions = sidecars.map((suffix) => existingFile(path + suffix));
  if (!database) {
    if (companions.some(Boolean)) throw new Error('An orphaned SQLite sidecar requires recovery before startup');
    closeSync(openSync(path, 'wx', 0o600));
    return;
  }

  // Validate all entries before changing any permissions. Never grant additional owner rights.
  if (process.platform === 'win32') return;
  for (const file of [database, ...companions]) {
    if (!file || (file.entry.mode & 0o7777n) === (file.entry.mode & 0o600n)) continue;
    const fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== file.entry.dev || stat.ino !== file.entry.ino) {
        throw new Error('SQLite file changed while checking its permissions');
      }
      fchmodSync(fd, Number(stat.mode & 0o600n));
    } finally {
      closeSync(fd);
    }
  }
}
