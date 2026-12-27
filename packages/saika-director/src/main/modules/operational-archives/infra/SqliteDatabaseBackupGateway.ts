import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, realpath, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

import { assertEvidenceFileContents } from '@/main/infrastructure/database/EvidenceFileContents';
import { replaceFileAtomic } from '@/main/shared-infra/files/replaceFileAtomic';
import { writeFileAtomic } from '@/main/shared-infra/files/writeFileAtomic';

import type {
  DatabaseBackupGateway,
  DatabaseBackupInspection,
  PendingDatabaseRestore,
} from '../application/OperationalArchivePorts';

import { passesIntegrityCheck, readSchemaVersionValue } from './databaseFileFacts';

export const PENDING_RESTORE_DATABASE = 'saika.restore-pending.db';
export const PENDING_RESTORE_MARKER = 'saika.restore-pending.json';

interface RestoreMarker extends PendingDatabaseRestore {
  readonly pendingFileName: typeof PENDING_RESTORE_DATABASE;
}

export class SqliteDatabaseBackupGateway implements DatabaseBackupGateway {
  private readonly restores = new SerialQueue();

  constructor(
    private readonly database: BetterSqlite3.Database,
    private readonly activeDatabasePath: string,
    private readonly stagingDirectory: string,
    private readonly latestSupportedSchemaVersion: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(path: string): Promise<DatabaseBackupInspection> {
    const destination = await this.backupPath(path);
    return withPrivateSnapshot(destination, async (temporary) => {
      // Reserve the file before SQLite opens it, even inside the private directory.
      const handle = await open(temporary, 'wx', 0o600);
      await handle.close();
      await this.database.backup(temporary);
      if (process.platform !== 'win32') await chmod(temporary, 0o600);
      const inspection = await this.inspectSnapshot(temporary, destination);
      if (!inspection.integrityOk) throw new Error('The created database backup failed its integrity check');
      await this.backupPath(destination);
      await replaceFileAtomic(temporary, destination);
      return inspection;
    });
  }

  async inspect(source: string): Promise<DatabaseBackupInspection> {
    const sourcePath = await this.backupPath(source);
    return withPrivateSnapshot(this.pendingDatabasePath(), async (temporary) => {
      await copySnapshot(sourcePath, temporary);
      return this.inspectSnapshot(temporary, sourcePath);
    });
  }

  /** SQLite, the digest and the restore all use the same bytes, isolated from external journals. */
  private async inspectSnapshot(snapshot: string, sourcePath: string): Promise<DatabaseBackupInspection> {
    const sourceStat = await stat(snapshot);
    const candidate = new Database(snapshot, { readonly: true, fileMustExist: true });
    let integrityOk = false;
    let schemaVersion = 0;
    let championshipCount = 0;
    try {
      candidate.pragma('trusted_schema = OFF');
      integrityOk = passesIntegrityCheck(candidate);
      const schemaValue = readSchemaVersionValue(candidate);
      if (schemaValue === undefined || !/^(0|[1-9]\d*)$/.test(schemaValue)) {
        throw new Error('The selected file has no valid Saika schema version');
      }
      schemaVersion = Number(schemaValue);
      const countRow = candidate.prepare('SELECT COUNT(*) AS count FROM championships').get() as { count: number };
      championshipCount = countRow.count;
      assertEvidenceFileContents(candidate);
    } finally {
      candidate.close();
    }
    return {
      path: sourcePath,
      fileName: basename(sourcePath),
      sizeBytes: sourceStat.size,
      sha256: await hashFile(snapshot),
      schemaVersion,
      championshipCount,
      integrityOk,
      inspectedAt: this.now().toISOString(),
    };
  }

  compatibilityIssues(inspection: DatabaseBackupInspection): readonly string[] {
    const issues: string[] = [];
    if (!inspection.integrityOk) issues.push('SQLite integrity check failed');
    if (inspection.schemaVersion < 3) issues.push('Legacy schemas below version 3 cannot be restored');
    if (inspection.schemaVersion > this.latestSupportedSchemaVersion) {
      issues.push(
        `Backup schema ${inspection.schemaVersion} is newer than supported schema ${this.latestSupportedSchemaVersion}`,
      );
    }
    return issues;
  }

  stageRestore(source: string, expectedSha256: string): Promise<PendingDatabaseRestore> {
    return this.restores.run(() => this.stageVerifiedRestore(source, expectedSha256));
  }

  private async stageVerifiedRestore(source: string, expectedSha256: string): Promise<PendingDatabaseRestore> {
    const sourcePath = await this.backupPath(source);
    const pendingPath = this.pendingDatabasePath();
    return withPrivateSnapshot(pendingPath, async (temporary) => {
      await copySnapshot(sourcePath, temporary);
      const inspection = await this.inspectSnapshot(temporary, sourcePath);
      if (inspection.sha256 !== expectedSha256) throw new Error('The restore candidate changed after inspection');
      const issues = this.compatibilityIssues(inspection);
      if (issues.length > 0) throw new Error(`The restore candidate is incompatible: ${issues.join('; ')}`);
      const marker: RestoreMarker = {
        sourceFileName: inspection.fileName,
        stagedSha256: inspection.sha256,
        schemaVersion: inspection.schemaVersion,
        stagedAt: this.now().toISOString(),
        recoveryCopyWillBeCreated: true,
        pendingFileName: PENDING_RESTORE_DATABASE,
      };
      // The startup coordinator only accepts the database named and verified by this marker.
      await replaceFileAtomic(temporary, pendingPath, () =>
        writeFileAtomic(this.markerPath(), `${JSON.stringify(marker)}\n`),
      );
      return marker;
    });
  }

  getPendingRestore(): Promise<PendingDatabaseRestore | null> {
    return this.restores.run(() => this.readPendingRestore());
  }

  private async readPendingRestore(): Promise<PendingDatabaseRestore | null> {
    let raw: string;
    try {
      raw = await readFile(this.markerPath(), 'utf8');
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    return parseRestoreMarker(raw);
  }

  cancelPendingRestore(): Promise<boolean> {
    return this.restores.run(async () => {
      const pending = await this.readPendingRestore();
      // Until the marker is gone startup still needs the complete, verified copy.
      await unlink(this.markerPath()).catch(ignoreMissing);
      await unlink(this.pendingDatabasePath()).catch(ignoreMissing);
      return pending !== null;
    });
  }

  private markerPath(): string {
    return join(this.stagingDirectory, PENDING_RESTORE_MARKER);
  }

  private pendingDatabasePath(): string {
    return join(this.stagingDirectory, PENDING_RESTORE_DATABASE);
  }

  /** Resolve directory aliases before opening a file or moving an existing destination aside. */
  private async backupPath(path: string): Promise<string> {
    const absolute = resolve(path);
    const candidate = join(await realpath(dirname(absolute)), basename(absolute));
    const active = await realpath(this.activeDatabasePath);
    const staging = await realpath(this.stagingDirectory);
    const reserved = [
      active,
      `${active}-wal`,
      `${active}-shm`,
      `${active}-journal`,
      join(staging, PENDING_RESTORE_DATABASE),
      join(staging, PENDING_RESTORE_MARKER),
    ];
    const invalid = () =>
      new Error('The active Director database and restore files cannot be used as backup or restore candidates');
    // SQLite trims the supplied filename. Never check one name and open another.
    if (
      candidate !== candidate.trimEnd() ||
      (process.platform === 'win32' && candidate.endsWith('.')) ||
      reserved.some((name) => fileKey(name) === fileKey(candidate))
    )
      throw invalid();
    const entry = await lstat(candidate, { bigint: true }).catch(ignoreMissing);
    if (entry) {
      if (!entry.isFile()) throw new Error('The selected backup must be a regular file');
      for (const name of reserved) {
        const file = await lstat(name, { bigint: true }).catch(ignoreMissing);
        if (file && entry.dev === file.dev && entry.ino === file.ino) throw invalid();
      }
    }
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (await lstat(candidate + suffix).catch(ignoreMissing)) {
        throw new Error('Choose a standalone database backup without SQLite sidecar files');
      }
    }
    return candidate;
  }
}

/** Only clean up a directory we successfully created. Keeping it adjacent permits atomic renames. */
async function withPrivateSnapshot<T>(destination: string, work: (snapshot: string) => Promise<T>): Promise<T> {
  const directory = `${destination}.partial-${crypto.randomUUID()}`;
  await mkdir(directory, { mode: 0o700 });
  try {
    return await work(join(directory, 'snapshot.db'));
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function copySnapshot(source: string, destination: string): Promise<void> {
  const entry = await lstat(source, { bigint: true });
  if (!entry.isFile()) throw new Error('The selected backup must be a regular file');
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino) {
      throw new Error('The selected backup changed while opening it');
    }
    await pipeline(handle.createReadStream(), createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
  } finally {
    await handle.close();
  }
}

function fileKey(path: string): string {
  return process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path;
}

export function parseRestoreMarker(raw: string): RestoreMarker {
  const value = JSON.parse(raw) as Partial<RestoreMarker>;
  if (
    value.pendingFileName !== PENDING_RESTORE_DATABASE ||
    typeof value.sourceFileName !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.stagedSha256 ?? '') ||
    !Number.isInteger(value.schemaVersion) ||
    typeof value.stagedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.stagedAt)) ||
    value.recoveryCopyWillBeCreated !== true
  ) {
    throw new Error('The pending database restore marker is invalid');
  }
  return value as RestoreMarker;
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolvePromise);
  });
  return hash.digest('hex');
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function ignoreMissing(error: unknown): void {
  if (!isMissing(error)) throw error;
}
