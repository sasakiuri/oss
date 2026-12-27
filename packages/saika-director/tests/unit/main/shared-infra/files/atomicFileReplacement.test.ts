// SPDX-License-Identifier: Apache-2.0
/**
 * The three atomic writers move a fully written temporary file over the destination, keep the previous file
 * until the move succeeds, and differ only in how the temporary file is written.
 */
import Database from 'better-sqlite3';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ElectronArchiveFileGateway } from '@/main/modules/operational-archives/infra/ElectronArchiveFileGateway';
import { applyPendingDatabaseRestoreSync } from '@/main/modules/operational-archives/infra/PendingDatabaseRestoreCoordinator';
import {
  PENDING_RESTORE_DATABASE,
  PENDING_RESTORE_MARKER,
  SqliteDatabaseBackupGateway,
} from '@/main/modules/operational-archives/infra/SqliteDatabaseBackupGateway';
import { writeFileAtomic } from '@/main/shared-infra/files/writeFileAtomic';

const failures = vi.hoisted(() => ({
  rename: null as ((from: string, to: string) => Error | null) | null,
  unlink: null as ((path: string) => Error | null) | null,
}));

vi.mock('electron', () => ({ dialog: {} }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    rename: vi.fn(async (from: string, to: string) => {
      const failure = failures.rename?.(String(from), String(to));
      if (failure) throw failure;
      return actual.rename(from, to);
    }),
    unlink: vi.fn(async (path: string) => {
      const failure = failures.unlink?.(String(path));
      if (failure) throw failure;
      return actual.unlink(path);
    }),
  };
});

let directory: string;
const databases: Database.Database[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'saika-atomic-'));
});
afterEach(async () => {
  failures.rename = null;
  failures.unlink = null;
  for (const database of databases.splice(0)) database.close();
  await rm(directory, { recursive: true, force: true });
});

function errorWithCode(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

/** Fails the move of the written temporary file onto the destination. */
function failFinalMove(): Error {
  const error = errorWithCode('EBUSY');
  failures.rename = (from) => (from.includes('.partial-') ? error : null);
  return error;
}

/** Fails moving the current destination aside with an error other than "missing". */
function failDisplacement(): Error {
  const error = errorWithCode('EACCES');
  failures.rename = (_from, to) => (to.includes('.previous-') ? error : null);
  return error;
}

function failDisplacedCleanup(): void {
  failures.unlink = (path) => (path.includes('.previous-') ? errorWithCode('EPERM') : null);
}

async function entries(): Promise<string[]> {
  return (await readdir(directory)).sort();
}

const writers = [
  {
    name: 'writeFileAtomic',
    write: (destination: string, content: string) => writeFileAtomic(destination, content),
    mode: 0o600,
  },
  {
    name: 'ElectronArchiveFileGateway.writeUtf8Atomic',
    write: (destination: string, content: string) =>
      new ElectronArchiveFileGateway().writeUtf8Atomic(destination, content),
    mode: 0o600,
  },
];

describe.each(writers)('$name', ({ write, mode }) => {
  it('writes a new file and leaves no temporary files', async () => {
    const destination = join(directory, 'output.json');

    await write(destination, '{"value":"Zoë"}\n');

    expect(await readFile(destination, 'utf8')).toBe('{"value":"Zoë"}\n');
    expect(await entries()).toEqual(['output.json']);
  });

  it.skipIf(process.platform === 'win32')('creates the file with its caller-specific permissions', async () => {
    const destination = join(directory, 'output.json');

    await write(destination, 'content');

    expect((await stat(destination)).mode & 0o777).toBe(mode);
  });

  it('replaces an existing file and removes the displaced copy', async () => {
    const destination = join(directory, 'output.json');
    await writeFile(destination, 'previous');

    await write(destination, 'next');

    expect(await readFile(destination, 'utf8')).toBe('next');
    expect(await entries()).toEqual(['output.json']);
  });

  it('restores the previous file and removes the temporary file when the final move fails', async () => {
    const destination = join(directory, 'output.json');
    await writeFile(destination, 'previous');
    const error = failFinalMove();

    await expect(write(destination, 'next')).rejects.toBe(error);

    expect(await readFile(destination, 'utf8')).toBe('previous');
    expect(await entries()).toEqual(['output.json']);
  });

  it('propagates a destination inspection failure without treating it as a missing file', async () => {
    const destination = join(directory, 'output.json');
    await writeFile(destination, 'previous');
    const error = errorWithCode('EACCES');
    vi.mocked(lstat).mockRejectedValueOnce(error);

    await expect(write(destination, 'next')).rejects.toBe(error);

    expect(await readFile(destination, 'utf8')).toBe('previous');
    expect(await entries()).toEqual(['output.json']);
  });

  it('keeps the destination untouched when it cannot be moved aside', async () => {
    const destination = join(directory, 'output.json');
    await writeFile(destination, 'previous');
    const error = failDisplacement();

    await expect(write(destination, 'next')).rejects.toBe(error);

    expect(await readFile(destination, 'utf8')).toBe('previous');
    expect(await entries()).toEqual(['output.json']);
  });

  it('reports success and keeps the displaced copy when only its cleanup fails', async () => {
    const destination = join(directory, 'output.json');
    await writeFile(destination, 'previous');
    failDisplacedCleanup();

    await write(destination, 'next');

    expect(await readFile(destination, 'utf8')).toBe('next');
    const remaining = await entries();
    expect(remaining).toHaveLength(2);
    expect(remaining[0]).toBe('output.json');
    expect(remaining[1]).toMatch(/^output\.json\.previous-[0-9a-f-]{36}$/);
    expect(await readFile(join(directory, remaining[1]!), 'utf8')).toBe('previous');
  });

  it('does not displace a directory and its contents when a file is expected', async () => {
    const destination = join(directory, 'output.json');
    await mkdir(destination);
    await writeFile(join(destination, 'original.txt'), 'original');

    await expect(write(destination, 'next')).rejects.toThrow();
    expect(await readFile(join(destination, 'original.txt'), 'utf8')).toBe('original');
    expect(await entries()).toEqual(['output.json']);
  });

  it('preserves an occupied rollback path as well as the destination', async () => {
    const destination = join(directory, 'output.json');
    const uuid = '00000000-0000-4000-8000-000000000000';
    const occupied = `${destination}.previous-${uuid}`;
    await writeFile(destination, 'previous');
    await writeFile(occupied, 'earlier recovery copy');
    const randomUUID = vi.spyOn(crypto, 'randomUUID').mockReturnValue(uuid);
    try {
      await expect(write(destination, 'next')).rejects.toMatchObject({ code: 'EEXIST' });
      expect(await readFile(destination, 'utf8')).toBe('previous');
      expect(await readFile(occupied, 'utf8')).toBe('earlier recovery copy');
      expect(await entries()).toHaveLength(2);
    } finally {
      randomUUID.mockRestore();
    }
  });

  it('refuses to reuse an existing temporary path', async () => {
    const destination = join(directory, 'output.json');
    const uuid = '00000000-0000-4000-8000-000000000000';
    const randomUUID = vi.spyOn(crypto, 'randomUUID').mockReturnValue(uuid);
    await writeFile(destination, 'previous');
    const occupied = `${destination}.partial-${uuid}`;
    await writeFile(occupied, 'someone else');

    try {
      await expect(write(destination, 'next')).rejects.toMatchObject({ code: 'EEXIST' });
      expect(await readFile(destination, 'utf8')).toBe('previous');
      expect(await readFile(occupied, 'utf8')).toBe('someone else');
    } finally {
      randomUUID.mockRestore();
    }
  });
});

describe('SqliteDatabaseBackupGateway file replacement', () => {
  function gateway() {
    const activePath = join(directory, 'saika.db');
    const database = new Database(activePath);
    databases.push(database);
    database.exec(`
      CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta (key, value) VALUES ('version', '41');
      CREATE TABLE championships (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      INSERT INTO championships (id, name) VALUES ('championship-1', 'Current championship');
    `);
    return new SqliteDatabaseBackupGateway(
      database,
      activePath,
      directory,
      41,
      () => new Date('2026-09-02T06:00:00.000Z'),
    );
  }

  function championshipName(path: string): unknown {
    const database = new Database(path, { readonly: true });
    try {
      return database.prepare('SELECT name FROM championships').pluck().get();
    } finally {
      database.close();
    }
  }

  it('replaces an existing backup destination and leaves no temporary files', async () => {
    const backupPath = join(directory, 'backup.db');
    await writeFile(backupPath, 'previous');

    await gateway().create(backupPath);

    expect(championshipName(backupPath)).toBe('Current championship');
    expect(await entries()).toEqual(['backup.db', 'saika.db']);
  });

  it('leaves an occupied backup temporary path intact and accepts a retry', async () => {
    const backups = gateway();
    const destination = join(directory, 'backup.db');
    const uuid = '00000000-0000-4000-8000-000000000000';
    const occupied = `${destination}.partial-${uuid}`;
    await writeFile(destination, 'previous');
    await writeFile(occupied, 'other work');
    const randomUUID = vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(uuid);
    try {
      await expect(backups.create(destination)).rejects.toMatchObject({ code: 'EEXIST' });
    } finally {
      randomUUID.mockRestore();
    }
    expect(await readFile(destination, 'utf8')).toBe('previous');
    expect(await readFile(occupied, 'utf8')).toBe('other work');
    await backups.create(destination);
    expect(championshipName(destination)).toBe('Current championship');
    expect(await readFile(occupied, 'utf8')).toBe('other work');
  });

  it.skipIf(process.platform === 'win32')('creates private database backups', async () => {
    const destination = join(directory, 'backup.db');
    await gateway().create(destination);
    expect((await stat(destination)).mode & 0o077).toBe(0);
  });

  it('restores the previous backup file when the final move fails', async () => {
    const backupPath = join(directory, 'backup.db');
    await writeFile(backupPath, 'previous');
    const backups = gateway();
    const error = failFinalMove();

    await expect(backups.create(backupPath)).rejects.toBe(error);

    expect(await readFile(backupPath, 'utf8')).toBe('previous');
    expect(await entries()).toEqual(['backup.db', 'saika.db']);
  });

  it('stages a restore copy and writes the marker as one JSON line, replacing earlier staged files', async () => {
    const backups = gateway();
    const candidatePath = join(directory, 'candidate.db');
    await backups.create(candidatePath);
    await writeFile(join(directory, PENDING_RESTORE_DATABASE), 'stale database');
    await writeFile(join(directory, PENDING_RESTORE_MARKER), 'stale marker');
    const inspected = await backups.inspect(candidatePath);

    const marker = await backups.stageRestore(candidatePath, inspected.sha256);

    expect(await readFile(join(directory, PENDING_RESTORE_MARKER), 'utf8')).toBe(`${JSON.stringify(marker)}\n`);
    expect(championshipName(join(directory, PENDING_RESTORE_DATABASE))).toBe('Current championship');
    expect(await entries()).toEqual(
      ['candidate.db', PENDING_RESTORE_DATABASE, PENDING_RESTORE_MARKER, 'saika.db'].sort(),
    );
  });

  it.skipIf(process.platform === 'win32')('keeps backups private even when replacing a public file', async () => {
    const backups = gateway();
    const path = join(directory, 'backup.db');
    await writeFile(path, 'old');
    await chmod(path, 0o644);
    await backups.create(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32')('keeps the pending database and marker private', async () => {
    const backups = gateway();
    const candidatePath = join(directory, 'candidate.db');
    await backups.create(candidatePath);
    await chmod(candidatePath, 0o644);
    const inspected = await backups.inspect(candidatePath);

    await backups.stageRestore(candidatePath, inspected.sha256);

    expect((await stat(join(directory, PENDING_RESTORE_MARKER))).mode & 0o777).toBe(0o600);
    expect((await stat(join(directory, PENDING_RESTORE_DATABASE))).mode & 0o777).toBe(0o600);
    expect((await stat(candidatePath)).mode & 0o777).toBe(0o644);
  });

  it.each(['-wal', '-shm', '-journal'])('refuses to overwrite a destination with a %s sidecar', async (suffix) => {
    const backups = gateway();
    const destination = join(directory, 'backup.db');
    await writeFile(destination, 'earlier file');
    await writeFile(destination + suffix, 'existing sidecar');
    await expect(backups.create(destination)).rejects.toThrow('sidecar');
    expect(await readFile(destination, 'utf8')).toBe('earlier file');
    expect(await readFile(destination + suffix, 'utf8')).toBe('existing sidecar');
  });

  it('does not inspect a live WAL or mix unverified changes into the staged copy', async () => {
    const backups = gateway();
    const candidate = await backups.create(join(directory, 'candidate.db'));
    const writer = new Database(candidate.path);
    databases.push(writer);
    writer.pragma('journal_mode = WAL');
    writer.pragma('wal_checkpoint(TRUNCATE)');
    writer.exec("UPDATE championships SET name = 'Uncheckpointed'");
    await expect(backups.inspect(candidate.path)).rejects.toThrow('sidecar');
    await expect(backups.stageRestore(candidate.path, candidate.sha256)).rejects.toThrow('sidecar');
    expect(await backups.getPendingRestore()).toBeNull();
    expect(writer.prepare('SELECT name FROM championships').pluck().get()).toBe('Uncheckpointed');
  });

  it('captures committed WAL changes without leaving journals next to the backup', async () => {
    const backups = gateway();
    const active = join(directory, 'saika.db');
    const writer = databases[0]!;
    writer.pragma('journal_mode = WAL');
    writer.exec("UPDATE championships SET name = 'At backup'");
    const candidate = await backups.create(join(directory, 'copy.db'));
    writer.exec("UPDATE championships SET name = 'After backup'");
    expect((await backups.inspect(candidate.path)).sha256).toBe(candidate.sha256);
    await backups.stageRestore(candidate.path, candidate.sha256);
    expect((await entries()).filter((name) => name.startsWith('copy.db'))).toEqual(['copy.db']);
    expect((await entries()).some((name) => name.includes('.partial-'))).toBe(false);
    databases.pop()!.close();
    const applied = applyPendingDatabaseRestoreSync(active, directory);
    expect(applied.applied).toBe(true);
    expect(championshipName(active)).toBe('At backup');
    expect(championshipName(applied.recoveryPath!)).toBe('After backup');
  });

  it('keeps the earlier marker and removes an uncommitted copy when the marker move fails', async () => {
    const backups = gateway();
    const candidatePath = join(directory, 'candidate.db');
    await backups.create(candidatePath);
    await writeFile(join(directory, PENDING_RESTORE_MARKER), 'earlier marker');
    const inspected = await backups.inspect(candidatePath);
    const error = errorWithCode('EBUSY');
    failures.rename = (from) => (from.includes(`${PENDING_RESTORE_MARKER}.partial-`) ? error : null);

    await expect(backups.stageRestore(candidatePath, inspected.sha256)).rejects.toBe(error);

    expect(await readFile(join(directory, PENDING_RESTORE_MARKER), 'utf8')).toBe('earlier marker');
    expect(await entries()).toEqual(['candidate.db', PENDING_RESTORE_MARKER, 'saika.db'].sort());
  });

  it('can still apply the previously staged database after a replacement marker fails', async () => {
    const backups = gateway();
    const previous = await backups.create(join(directory, 'previous.db'));
    const pending = await backups.stageRestore(previous.path, previous.sha256);
    databases[0]!.prepare('UPDATE championships SET name = ?').run('New championship');
    const next = await backups.create(join(directory, 'next.db'));
    const error = errorWithCode('EBUSY');
    failures.rename = (from) => (from.includes(`${PENDING_RESTORE_MARKER}.partial-`) ? error : null);

    await expect(backups.stageRestore(next.path, next.sha256)).rejects.toBe(error);
    expect(await backups.getPendingRestore()).toEqual(pending);
    expect((await entries()).some((file) => /\.(?:previous|partial)-/.test(file))).toBe(false);
    databases.pop()!.close();
    const active = join(directory, 'saika.db');
    const applied = applyPendingDatabaseRestoreSync(active, directory);
    expect(applied).toMatchObject({ applied: true, sourceFileName: 'previous.db' });
    expect(championshipName(active)).toBe('Current championship');
    expect(championshipName(applied.recoveryPath!)).toBe('New championship');
  });

  it('does not remove the staged database if the cancellation cannot remove the marker', async () => {
    const backups = gateway();
    const candidate = await backups.create(join(directory, 'candidate.db'));
    const pending = await backups.stageRestore(candidate.path, candidate.sha256);
    const error = errorWithCode('EPERM');
    failures.unlink = (path) => (path.endsWith(PENDING_RESTORE_MARKER) ? error : null);

    await expect(backups.cancelPendingRestore()).rejects.toBe(error);
    expect(await backups.getPendingRestore()).toEqual(pending);
    expect(championshipName(join(directory, PENDING_RESTORE_DATABASE))).toBe('Current championship');
    failures.unlink = null;
    expect(await backups.cancelPendingRestore()).toBe(true);
    expect(await entries()).toEqual(['candidate.db', 'saika.db']);
  });

  it('observes simultaneous staging, status reads and cancellation in request order', async () => {
    const backups = gateway();
    const candidate = await backups.create(join(directory, 'candidate.db'));
    const [pending, observed, cancelled] = await Promise.all([
      backups.stageRestore(candidate.path, candidate.sha256),
      backups.getPendingRestore(),
      backups.cancelPendingRestore(),
    ]);
    expect(observed).toEqual(pending);
    expect(cancelled).toBe(true);
    expect(await backups.getPendingRestore()).toBeNull();
    expect(await entries()).toEqual(['candidate.db', 'saika.db']);
  });

  it('leaves a conflicting restore temporary file intact and accepts a retry', async () => {
    const backups = gateway();
    const candidate = await backups.create(join(directory, 'candidate.db'));
    const uuid = '00000000-0000-4000-8000-000000000000';
    const occupied = join(directory, `${PENDING_RESTORE_DATABASE}.partial-${uuid}`);
    await writeFile(occupied, 'another writer');
    const randomUUID = vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(uuid);
    try {
      await expect(backups.stageRestore(candidate.path, candidate.sha256)).rejects.toMatchObject({ code: 'EEXIST' });
      expect(await readFile(occupied, 'utf8')).toBe('another writer');
      expect(await backups.getPendingRestore()).toBeNull();
    } finally {
      randomUUID.mockRestore();
    }
    await expect(backups.stageRestore(candidate.path, candidate.sha256)).resolves.toMatchObject({
      stagedSha256: candidate.sha256,
    });
  });

  it('identifies the recoverable copy if both the marker and the rollback fail', async () => {
    const backups = gateway();
    const candidate = await backups.create(join(directory, 'candidate.db'));
    await writeFile(join(directory, PENDING_RESTORE_DATABASE), 'previous');
    const commitError = errorWithCode('EBUSY');
    const rollbackError = errorWithCode('EPERM');
    failures.rename = (from) => {
      if (from.includes(`${PENDING_RESTORE_MARKER}.partial-`)) return commitError;
      if (from.includes(`${PENDING_RESTORE_DATABASE}.previous-`)) return rollbackError;
      return null;
    };

    const operation = backups.stageRestore(candidate.path, candidate.sha256);
    await expect(operation).rejects.toBeInstanceOf(AggregateError);
    const displaced = (await entries()).find((name) => name.startsWith(`${PENDING_RESTORE_DATABASE}.previous-`))!;
    expect(await readFile(join(directory, displaced), 'utf8')).toBe('previous');
    await expect(operation).rejects.toMatchObject({
      errors: [commitError, rollbackError],
      message: expect.stringContaining(join(directory, displaced)),
    });
  });
});
