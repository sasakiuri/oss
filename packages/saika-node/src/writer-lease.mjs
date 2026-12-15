// SPDX-License-Identifier: MIT
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { checkLedgerFile, inspectLedger } from './ledger-format.mjs';
import { localLedgerPath } from './ledger-location.mjs';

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

function lockDatabase(databasePath) {
  const path = ledgerPath(databasePath) + '.writer-lock.sqlite';
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('Invalid writer lock file');
  const lock = new DatabaseSync(path);
  try {
    // Reserve the single SQLite writer without upgrading past readers during simultaneous first starts.
    lock.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
  } catch (error) {
    lock.close();
    if (error.errcode === 5 || error.errcode === 6)
      throw new Error('An ACTIVE Saika Node already owns this ledger', { cause: error });
    throw error;
  }
  return lock;
}

function lockTable(lock) {
  const row = lock.prepare('SELECT name FROM sqlite_schema LIMIT 1').get();
  if (row && row.name !== 'retired_office_writer') throw new Error('Expected an empty writer lock database');
  return row?.name;
}

/** Hold the local writer lock until the store has closed. Never unlink a live lock file. */
export function acquireWriterLease(databasePath) {
  const lock = lockDatabase(databasePath);
  try {
    if (lockTable(lock)) throw new Error('This office ledger has been retired to read-only use.');
  } catch (error) {
    lock.close();
    throw error;
  }
  return {
    close() {
      if (lock.isOpen) lock.close();
    },
  };
}

/** Record the withdrawal of this local installation while holding the same lock as an active service. */
export function retireOfficeWriter(database, { workspaceId, meetId, profileId }, reason) {
  if (typeof reason !== 'string' || !reason.trim())
    throw new Error('Supply the reason for retiring this office writer.');
  const filename = localLedgerPath(database);
  checkLedgerFile({ database: filename, workspaceId, meetId, mode: 'REPLAY' });
  const lock = lockDatabase(filename);
  try {
    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
      const identity = inspectLedger(db);
      if (identity.workspaceId !== workspaceId || identity.meetId !== meetId)
        throw new Error('The retiring configuration belongs to a different workspace or meet.');
      const knownProfiles = db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='saika_active_service_identities'")
        .get();
      if (
        !knownProfiles ||
        !db.prepare('SELECT 1 FROM saika_active_service_identities WHERE profile_id=? LIMIT 1').get(profileId)
      )
        throw new Error('The supplied profile was not recorded as an active service of this ledger.');
    } finally {
      db.close();
    }
    if (lockTable(lock)) {
      const previous = JSON.parse(
        lock.prepare('SELECT record FROM retired_office_writer WHERE singleton=1').get().record,
      );
      if (
        previous.workspaceId !== workspaceId ||
        previous.meetId !== meetId ||
        previous.profileId !== profileId ||
        previous.reason !== reason
      )
        throw new Error('This office writer has a different retirement on record.');
      return previous;
    }
    const record = {
      state: 'RETIRED_TO_READ_ONLY',
      workspaceId,
      meetId,
      profileId,
      reason,
      retiredAt: new Date().toISOString(),
    };
    // Older services require an empty lock database. Committing the retirement here
    // blocks their original ACTIVE profile while preserving every byte in the ledger.
    lock.exec(`CREATE TABLE retired_office_writer (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),record TEXT NOT NULL CHECK(json_valid(record))) STRICT`);
    lock.prepare('INSERT INTO retired_office_writer VALUES(1,?)').run(JSON.stringify(record));
    lock.exec('COMMIT');
    return record;
  } finally {
    lock.close();
  }
}
