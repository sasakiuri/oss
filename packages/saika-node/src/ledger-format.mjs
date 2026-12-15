// SPDX-License-Identifier: MIT
// @ts-check
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { certificatePublicKeySha256 } from '@sasakiuri/saika-protocol/v3-node/tls-identity';

import { recordWriterRuntime } from './sqlite-runtime.mjs';

const applicationId = 0x53414b4e; // "SAKN", Saika Node
const userVersion = 1;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const tables = [
  'installation',
  'commands',
  'case_receipts',
  'case_receipt_conflicts',
  'case_entries',
  'blob_uploads',
  'blob_chunks',
  'authority_registry',
];

/**
 * Opens a Saika Node ledger for reading only: query_only, and schema views and triggers may not use unsafe
 * functions or virtual tables (trusted_schema=OFF). Open an immutable file, such as an archive snapshot, by URI
 * so SQLite never creates journal files beside it. Callers check the installation with inspectLedger.
 * @param {string} filename
 * @param {{ immutable?: boolean }} [options]
 */
export function openLedgerReader(filename, { immutable = false } = {}) {
  let location = filename;
  if (immutable) {
    const uri = pathToFileURL(filename);
    uri.searchParams.set('immutable', '1');
    uri.searchParams.set('mode', 'ro');
    location = uri.href;
  }
  const db = new DatabaseSync(location, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

function empty(db) {
  return (
    db.prepare('PRAGMA application_id').get().application_id === 0 &&
    db.prepare('PRAGMA user_version').get().user_version === 0 &&
    !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()
  );
}

/** Read and validate the format and installation identity, including on immutable archive snapshots. */
export function inspectLedger(db) {
  if (
    db.prepare('PRAGMA application_id').get().application_id !== applicationId ||
    db.prepare('PRAGMA user_version').get().user_version !== userVersion
  ) {
    throw new Error('Unknown Saika Node ledger format or version');
  }
  const names = new Set(
    db
      .prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND strict=1")
      .all()
      .map((row) => row.name),
  );
  if (!tables.every((name) => names.has(name))) throw new Error('Required Saika Node ledger tables are missing');
  const owners = db.prepare('SELECT singleton, workspace, meet FROM installation LIMIT 2').all();
  if (
    owners.length !== 1 ||
    owners[0].singleton !== 1 ||
    !uuid.test(owners[0].workspace) ||
    !uuid.test(owners[0].meet)
  ) {
    throw new Error('Invalid Saika Node installation identity');
  }
  return { applicationId, userVersion, workspaceId: owners[0].workspace, meetId: owners[0].meet };
}

export function verifyLedgerIntegrity(db) {
  const result = db.prepare('PRAGMA integrity_check(1)').get();
  if (result?.integrity_check !== 'ok') throw new Error('SQLite integrity check failed');
  if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('SQLite foreign key check failed');
}

function inspectInstallation(db, { workspaceId, meetId, mode }) {
  const owner = inspectLedger(db);
  if (owner.workspaceId !== workspaceId || owner.meetId !== meetId) {
    throw new Error('Database belongs to a different workspace or meet.');
  }
  if (mode === 'ACTIVE' && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='saika_recovery_hold'").get()) {
    throw new Error('A restored archive requires recovery mode.');
  }
}

/** A read-only HTTPS host must not advertise a profile or public key used by the active service. */
export function bindServiceIdentity(db, { mode, profileId, recoverySourceIdentity }, certificate) {
  if (typeof profileId !== 'string' || !uuid.test(profileId)) throw new Error('Invalid service profile.');
  const keyDigest = certificatePublicKeySha256(certificate);
  if (mode === 'ACTIVE') {
    db.exec(`CREATE TABLE IF NOT EXISTS saika_active_service_identities (
      profile_id TEXT NOT NULL, key_sha256 TEXT NOT NULL, PRIMARY KEY(profile_id,key_sha256)
    ) STRICT`);
    db.prepare('INSERT OR IGNORE INTO saika_active_service_identities VALUES(?,?)').run(profileId, keyDigest);
    return;
  }
  const hasTable = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='saika_active_service_identities'")
    .get();
  const hasHistory = hasTable && db.prepare('SELECT 1 FROM saika_active_service_identities LIMIT 1').get();
  if (hasHistory) {
    if (
      !db
        .prepare('SELECT 1 FROM saika_active_service_identities WHERE profile_id=? OR key_sha256=? LIMIT 1')
        .get(profileId, keyDigest)
    )
      return;
  } else {
    if (
      typeof recoverySourceIdentity?.profileId !== 'string' ||
      !uuid.test(recoverySourceIdentity.profileId) ||
      typeof recoverySourceIdentity.publicKeySha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(recoverySourceIdentity.publicKeySha256)
    )
      throw new Error(
        'This ledger has no active service identity history. Supply the independently retained recoverySourceIdentity.',
      );
    if (recoverySourceIdentity.profileId !== profileId && recoverySourceIdentity.publicKeySha256 !== keyDigest) return;
  }
  throw new Error('Use a separate service identity with a different profile ID and TLS key for read-only access.');
}

function checkWalInstallation(filename, config) {
  // These main-file fields are committed before WAL is enabled and remain fixed during checkpoints.
  const header = execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./read-ledger-header.mjs', import.meta.url)), filename],
    { windowsHide: true },
  );
  if (
    header.length !== 100 ||
    header.toString('latin1', 0, 16) !== 'SQLite format 3\0' ||
    header.readUInt32BE(60) !== userVersion ||
    header.readUInt32BE(68) !== applicationId
  )
    throw new Error('Unknown Saika Node ledger format or version');
  const db = openLedgerReader(filename);
  try {
    db.exec('BEGIN');
    inspectInstallation(db, config);
  } finally {
    db.close();
  }
}

/** Reject foreign files before taking a writer lease or opening their journals. */
export function checkLedgerFile(config) {
  if (!uuid.test(config.workspaceId) || !uuid.test(config.meetId)) throw new Error('Invalid installation identity');
  const file = statSync(config.database, { throwIfNoEntry: false });
  if (file && !file.isFile()) throw new Error('Expected a regular ledger file');
  const filename = file ? realpathSync(config.database) : config.database;
  if (file?.size) {
    const hasWal = () => existsSync(filename + '-wal');
    if (hasWal()) return checkWalInstallation(filename, config);
    const db = openLedgerReader(filename, { immutable: true });
    let recognized = false;
    let inspectWal = false;
    try {
      if (!empty(db)) {
        inspectInstallation(db, config);
        recognized = true;
      }
    } catch (error) {
      if (!hasWal()) throw error;
      inspectWal = true;
    } finally {
      db.close();
    }
    if (inspectWal || hasWal()) return checkWalInstallation(filename, config);
    if (recognized) return;
  }
  // An apparently blank main file with an outstanding journal may belong to another application.
  if (config.mode !== 'ACTIVE' || ['-wal', '-shm', '-journal'].some((suffix) => existsSync(filename + suffix))) {
    throw new Error('Cannot initialize an unrecognized ledger with journals or in read-only mode');
  }
}

/** Bind locally owned procedure records to the original Node and epoch. Never adopt a different writer from configuration. */
function inspectWriterIdentity(db, { nodeId, ownerEpoch }, readOnly) {
  if (nodeId === undefined && ownerEpoch === undefined) return;
  if (!uuid.test(nodeId) || !uuid.test(ownerEpoch)) throw new Error('Invalid procedure owner identity');
  if (!readOnly)
    db.exec(`CREATE TABLE IF NOT EXISTS procedure_owner (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), node TEXT NOT NULL, epoch TEXT NOT NULL
  ) STRICT;`);
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='procedure_owner'").get();
  const owner = exists && db.prepare('SELECT node, epoch FROM procedure_owner WHERE singleton=1').get();
  if (!owner && !readOnly) db.prepare('INSERT INTO procedure_owner VALUES(1,?,?)').run(nodeId, ownerEpoch);
  else if (!owner || owner.node !== nodeId || owner.epoch !== ownerEpoch)
    throw new Error('Procedure owner identity differs from the ledger');
}

/** Construct every module schema in the same transaction as the initial format stamp and owner row. */
export function openLedger(config, initializeModules) {
  const readOnly = config.mode !== 'ACTIVE';
  if (!readOnly && existsSync(config.database)) {
    // Include committed WAL records. Closing a writable connection here could checkpoint damaged evidence.
    const inspection = openLedgerReader(config.database);
    try {
      inspection.exec('BEGIN');
      verifyLedgerIntegrity(inspection);
    } finally {
      inspection.close();
    }
  }
  const db = new DatabaseSync(config.database, { readOnly });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL');
    const fresh = empty(db);
    if (fresh && readOnly) throw new Error('A read-only node requires an existing Saika Node ledger');
    if (!fresh) inspectInstallation(db, config);
    if (fresh) {
      // Commit the complete format to the main database before any records can enter a WAL.
      // Smaller pages reduce WAL write amplification for distributed receipt ledgers.
      if (config.venueSync) db.exec('PRAGMA page_size=1024');
      if (db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode !== 'delete')
        throw new Error('Cannot initialize ledger journal');
    }
    if (!readOnly) db.exec('BEGIN IMMEDIATE');
    if (fresh) {
      db.exec(`PRAGMA application_id=${applicationId}; PRAGMA user_version=${userVersion};
        CREATE TABLE installation (
          singleton INTEGER PRIMARY KEY CHECK(singleton = 1), workspace TEXT NOT NULL, meet TEXT NOT NULL
        ) STRICT;
        CREATE TABLE commands (
          id TEXT PRIMARY KEY, principal TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL
        ) STRICT;`);
      db.prepare('INSERT INTO installation VALUES (1, ?, ?)').run(config.workspaceId, config.meetId);
    }
    inspectWriterIdentity(db, config, readOnly);
    initializeModules(db, readOnly);
    if (!readOnly) {
      recordWriterRuntime(db);
      if (fresh) inspectInstallation(db, config);
      db.exec('COMMIT; PRAGMA journal_mode=WAL');
    }
    if (
      db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal' ||
      db.prepare('PRAGMA foreign_keys').get().foreign_keys !== 1 ||
      db.prepare('PRAGMA synchronous').get().synchronous !== 2
    )
      throw new Error('Required SQLite settings are unavailable.');
    return db;
  } catch (error) {
    db.close(); // SQLite rolls back an unfinished schema transaction on close.
    throw error;
  }
}
