// SPDX-License-Identifier: MIT
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function ledgerPath(filename) {
  const path = resolve(filename);
  // A first start has no database yet. Its existing parent still has a canonical path.
  if (!lstatSync(path, { throwIfNoEntry: false })) return join(realpathSync(dirname(path)), basename(path));
  const canonical = realpathSync(path);
  const file = statSync(canonical);
  // Hard-linked SQLite databases would also give the same ledger separate WAL/journal names.
  if (!file.isFile() || file.nlink !== 1) throw new Error('The ledger must be a regular file with one hard link');
  return canonical;
}

/** Hold the local writer lock until the store has closed. Never unlink a live lock file. */
export function acquireWriterLease(databasePath) {
  const path = ledgerPath(databasePath) + '.writer-lock.sqlite';
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('Invalid writer lock file');
  const lock = new DatabaseSync(path);
  try {
    // Reserve the single SQLite writer without upgrading past readers during simultaneous first starts.
    lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
    if (lock.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
      throw new Error('Expected an empty writer lock database');
  } catch (error) {
    lock.close();
    if (error.errcode === 5 || error.errcode === 6)
      throw new Error('An ACTIVE Saika Node already owns this ledger', { cause: error });
    throw error;
  }
  return {
    close() {
      if (lock.isOpen) lock.close();
    },
  };
}
