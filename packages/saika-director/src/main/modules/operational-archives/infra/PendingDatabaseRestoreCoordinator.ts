import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import Database from 'better-sqlite3';

import { assertEvidenceFileContents } from '@/main/infrastructure/database/EvidenceFileContents';
import { allMigrations } from '@/main/infrastructure/database/migrations';

import { passesIntegrityCheck, readSchemaVersionValue } from './databaseFileFacts';
import { parseRestoreMarker, PENDING_RESTORE_DATABASE, PENDING_RESTORE_MARKER } from './SqliteDatabaseBackupGateway';

const SIDECARS = ['-wal', '-shm', '-journal'];

export interface PendingRestoreApplicationResult {
  readonly applied: boolean;
  readonly sourceFileName?: string;
  readonly recoveryPath?: string;
  readonly error?: string;
}

/**
 * Applies a verified restore before the application database is opened.
 * The previous database is retained beside it as a timestamped recovery copy.
 */
export function applyPendingDatabaseRestoreSync(
  activeDatabasePath: string,
  stagingDirectory: string,
): PendingRestoreApplicationResult {
  const markerPath = join(stagingDirectory, PENDING_RESTORE_MARKER);
  const pendingPath = join(stagingDirectory, PENDING_RESTORE_DATABASE);
  let workspace: string | undefined;
  let recoveryPath: string | undefined;
  try {
    if (!regularFileExists(markerPath)) return { applied: false };
    const marker = withRegularFile(markerPath, (fd) => {
      if (fstatSync(fd).size > 64 * 1024) throw new Error('The pending database restore marker is too large');
      const bytes = readFileSync(fd);
      try {
        return parseRestoreMarker(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        // The startup error is logged. JSON diagnostics can include the marker's contents.
        throw new Error('The pending database restore marker is invalid');
      }
    });
    if (marker.schemaVersion < 3 || marker.schemaVersion > (allMigrations.at(-1)?.version ?? 0)) {
      throw new Error('The staged database schema is unsupported by this version of Director');
    }
    if (!regularFileExists(pendingPath)) throw new Error('The staged database file is missing');

    // SQLite can read adjacent journals that are outside the verified file digest.
    // Inspect the exact copy being installed, in a new directory on the destination volume.
    workspace = mkdtempSync(join(dirname(activeDatabasePath), '.saika-restore-'));
    const replacementPath = join(workspace, 'replacement.db');
    copyPrivateDatabase(pendingPath, replacementPath);
    if (sha256FileSync(replacementPath) !== marker.stagedSha256) {
      throw new Error('The staged database digest no longer matches the inspected candidate');
    }
    assertRestorableDatabase(replacementPath, marker.schemaVersion);

    const hasActive = regularFileExists(activeDatabasePath);
    for (const suffix of SIDECARS) {
      if (regularFileExists(activeDatabasePath + suffix) && !hasActive) {
        throw new Error('An orphaned SQLite sidecar is present at the restore destination');
      }
    }
    if (hasActive) {
      checkpointAndClose(activeDatabasePath);
      if (process.platform !== 'win32') {
        for (const suffix of ['', ...SIDECARS]) {
          const path = activeDatabasePath + suffix;
          if (regularFileExists(path)) withRegularFile(path, (fd) => fchmodSync(fd, 0o600));
        }
      }
      recoveryPath = nextRecoveryPath(activeDatabasePath);
      displaceActiveDatabase(activeDatabasePath, recoveryPath);
    }

    try {
      renameSync(replacementPath, activeDatabasePath);
      assertRestorableDatabase(activeDatabasePath, marker.schemaVersion);
      // Remove the control marker first. Once it is gone, an orphaned staged
      // copy is harmless and the verified replacement will not be replayed.
      rmSync(markerPath, { force: true });
    } catch (error) {
      removeDatabaseFiles(activeDatabasePath);
      if (recoveryPath) restoreRecoveryDatabase(activeDatabasePath, recoveryPath);
      throw error;
    }
    try {
      rmSync(pendingPath, { force: true });
    } catch {
      // The removed marker prevents replay. Failure to delete the staged file
      // does not invalidate the completed restore.
    }
    return {
      applied: true,
      sourceFileName: marker.sourceFileName,
      ...(recoveryPath ? { recoveryPath } : {}),
    };
  } catch (error) {
    return { applied: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (workspace) {
      try {
        rmSync(workspace, { recursive: true, force: true });
      } catch {
        // A private leftover directory cannot trigger a restore.
      }
    }
  }
}

function regularFileExists(path: string): boolean {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats) return false;
  if (!stats.isFile() || stats.nlink !== 1) throw new Error('A restore path must be a single regular file');
  return true;
}

function withRegularFile<T>(path: string, operation: (fd: number) => T): T {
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

function copyPrivateDatabase(source: string, destination: string): void {
  withRegularFile(source, (input) => {
    const output = openSync(destination, 'wx', 0o600);
    try {
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      let bytesRead: number;
      while ((bytesRead = readSync(input, buffer, 0, buffer.length, null)) > 0) {
        writeFileSync(output, buffer.subarray(0, bytesRead));
      }
    } finally {
      closeSync(output);
    }
  });
}

function checkpointAndClose(path: string): void {
  const database = new Database(path, { fileMustExist: true, timeout: 0 });
  try {
    if (database.pragma('wal_checkpoint(TRUNCATE)', { simple: true }) === 1) {
      throw new Error('The active database is busy and cannot be restored');
    }
  } finally {
    database.close();
  }
}

function assertRestorableDatabase(path: string, expectedSchemaVersion: number): void {
  const database = new Database(path, { readonly: true, fileMustExist: true });
  try {
    database.pragma('trusted_schema = OFF');
    if (!passesIntegrityCheck(database)) {
      throw new Error('The staged database failed its startup integrity check');
    }
    const schemaValue = readSchemaVersionValue(database);
    if (schemaValue === undefined || Number(schemaValue) !== expectedSchemaVersion) {
      throw new Error('The staged database schema changed after it was selected');
    }
    assertEvidenceFileContents(database);
  } finally {
    database.close();
  }
}

function nextRecoveryPath(activeDatabasePath: string): string {
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  return join(
    dirname(activeDatabasePath),
    `${basename(activeDatabasePath)}.pre-restore-${stamp}-${crypto.randomUUID()}`,
  );
}

function moveSidecarIfPresent(source: string, destination: string): void {
  if (regularFileExists(source)) renameSync(source, destination);
}

function displaceActiveDatabase(activeDatabasePath: string, recoveryPath: string): void {
  renameSync(activeDatabasePath, recoveryPath);
  try {
    for (const suffix of SIDECARS) moveSidecarIfPresent(activeDatabasePath + suffix, recoveryPath + suffix);
  } catch (error) {
    restoreRecoveryDatabase(activeDatabasePath, recoveryPath);
    throw error;
  }
}

function restoreRecoveryDatabase(activeDatabasePath: string, recoveryPath: string): void {
  renameSync(recoveryPath, activeDatabasePath);
  for (const suffix of SIDECARS) moveSidecarIfPresent(recoveryPath + suffix, activeDatabasePath + suffix);
}

function removeDatabaseFiles(databasePath: string): void {
  rmSync(databasePath, { force: true });
  for (const suffix of SIDECARS) rmSync(databasePath + suffix, { force: true });
}

function sha256FileSync(path: string): string {
  const hash = createHash('sha256');
  const descriptor = openSync(path, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead: number;
    while ((bytesRead = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    closeSync(descriptor);
  }
}
