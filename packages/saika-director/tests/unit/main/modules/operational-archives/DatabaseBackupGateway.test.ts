import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';

import { applyPendingDatabaseRestoreSync } from '@/main/modules/operational-archives/infra/PendingDatabaseRestoreCoordinator';
import {
  PENDING_RESTORE_DATABASE,
  PENDING_RESTORE_MARKER,
  SqliteDatabaseBackupGateway,
} from '@/main/modules/operational-archives/infra/SqliteDatabaseBackupGateway';

describe('SqliteDatabaseBackupGateway', () => {
  let directory: string | undefined;
  let database: Database.Database | undefined;

  afterEach(async () => {
    database?.close();
    database = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it('creates an integrity-checked backup and restores it on startup while retaining the current database', async () => {
    directory = await mkdtemp(join(tmpdir(), 'saika-archive-'));
    const activePath = join(directory, 'saika.db');
    const candidatePath = join(directory, 'candidate.db');
    const backupPath = join(directory, 'backup.db');

    database = createDatabase(activePath, 'Current championship');
    const gateway = new SqliteDatabaseBackupGateway(
      database,
      activePath,
      directory,
      41,
      () => new Date('2026-09-02T06:00:00.000Z'),
    );
    const backup = await gateway.create(backupPath);
    expect(backup).toMatchObject({ integrityOk: true, schemaVersion: 41, championshipCount: 1 });
    expect(backup.sha256).toMatch(/^[a-f0-9]{64}$/);

    const candidateDatabase = createDatabase(candidatePath, 'Restored championship');
    candidateDatabase.close();
    const candidate = await gateway.inspect(candidatePath);
    const pending = await gateway.stageRestore(candidatePath, candidate.sha256);
    expect(pending).toMatchObject({ sourceFileName: 'candidate.db', recoveryCopyWillBeCreated: true });

    database.close();
    database = undefined;
    const applied = applyPendingDatabaseRestoreSync(activePath, directory);
    expect(applied.applied).toBe(true);
    expect(applied.recoveryPath && existsSync(applied.recoveryPath)).toBe(true);

    const restored = new Database(activePath, { readonly: true });
    expect(restored.prepare('SELECT name FROM championships').pluck().get()).toBe('Restored championship');
    restored.close();
    const recovery = new Database(applied.recoveryPath!, { readonly: true });
    expect(recovery.prepare('SELECT name FROM championships').pluck().get()).toBe('Current championship');
    recovery.close();
  });

  it('protects the live database and restore files even through an alternate directory name', async () => {
    directory = await mkdtemp(join(tmpdir(), 'saika-archive-'));
    const activePath = join(directory, 'saika.db');
    database = createDatabase(activePath, 'Current championship');
    const gateway = new SqliteDatabaseBackupGateway(database, activePath, directory, 41);
    const alias = join(directory, 'alias');
    await symlink(directory, alias, 'junction');
    const initial = await stat(activePath);
    for (const name of [
      'saika.db',
      'saika.db-shm',
      'saika.db-wal',
      'saika.db-journal',
      PENDING_RESTORE_DATABASE,
      PENDING_RESTORE_MARKER,
    ]) {
      await expect(gateway.create(join(alias, name))).rejects.toThrow('cannot be used');
      await expect(gateway.inspect(join(alias, name))).rejects.toThrow('cannot be used');
    }
    expect((await stat(activePath)).ino).toBe(initial.ino);
    expect(database.prepare('SELECT name FROM championships').pluck().get()).toBe('Current championship');
  });

  it('rejects hard links to the active database as both backup destinations and restore sources', async () => {
    directory = await mkdtemp(join(tmpdir(), 'saika-archive-'));
    const activePath = join(directory, 'saika.db');
    database = createDatabase(activePath, 'Current championship');
    const gateway = new SqliteDatabaseBackupGateway(database, activePath, directory, 41);
    const alias = join(directory, 'alias.db');
    await link(activePath, alias);
    await expect(gateway.inspect(alias)).rejects.toThrow('cannot be used');
    await expect(gateway.stageRestore(alias, '0'.repeat(64))).rejects.toThrow('cannot be used');
    await expect(gateway.create(alias)).rejects.toThrow('cannot be used');
    expect((await stat(alias)).ino).toBe((await stat(activePath)).ino);

    const staged = join(directory, PENDING_RESTORE_DATABASE);
    const stagedAlias = join(directory, 'staged-alias.db');
    await writeFile(staged, 'pending restore');
    await link(staged, stagedAlias);
    await expect(gateway.create(stagedAlias)).rejects.toThrow('cannot be used');
    expect(await readFile(stagedAlias, 'utf8')).toBe('pending restore');
  });

  it('never moves a directory aside when a backup destination is not a regular file', async () => {
    directory = await mkdtemp(join(tmpdir(), 'saika-archive-'));
    const activePath = join(directory, 'saika.db');
    database = createDatabase(activePath, 'Current championship');
    const gateway = new SqliteDatabaseBackupGateway(database, activePath, directory, 41);
    const folder = join(directory, 'records');
    await mkdir(folder);
    await writeFile(join(folder, 'keep'), 'original');
    await expect(gateway.create(folder)).rejects.toThrow('regular file');
    expect(await readFile(join(folder, 'keep'), 'utf8')).toBe('original');
  });

  it.skipIf(process.platform === 'win32')('does not follow or displace a symbolic link', async () => {
    directory = await mkdtemp(join(tmpdir(), 'saika-archive-'));
    const activePath = join(directory, 'saika.db');
    database = createDatabase(activePath, 'Current championship');
    const gateway = new SqliteDatabaseBackupGateway(database, activePath, directory, 41);
    const alias = join(directory, 'alias.db');
    await symlink(activePath, alias);
    await expect(gateway.inspect(alias)).rejects.toThrow('regular file');
    await expect(gateway.create(alias)).rejects.toThrow('regular file');
    expect((await stat(alias)).ino).toBe((await stat(activePath)).ino);
  });

  it('rejects a candidate that changes after inspection', async () => {
    directory = await mkdtemp(join(tmpdir(), 'saika-archive-'));
    const activePath = join(directory, 'saika.db');
    const candidatePath = join(directory, 'candidate.db');
    database = createDatabase(activePath, 'Current championship');
    const candidateDatabase = createDatabase(candidatePath, 'Candidate championship');
    candidateDatabase.close();
    const gateway = new SqliteDatabaseBackupGateway(database, activePath, directory, 41);
    const inspected = await gateway.inspect(candidatePath);

    const changed = new Database(candidatePath);
    changed.prepare('UPDATE championships SET name = ?').run('Changed after inspection');
    changed.close();

    await expect(gateway.stageRestore(candidatePath, inspected.sha256)).rejects.toThrow('changed after inspection');
  });

  it('leaves the active database untouched when the staged restore is tampered with', async () => {
    directory = await mkdtemp(join(tmpdir(), 'saika-archive-'));
    const activePath = join(directory, 'saika.db');
    const candidatePath = join(directory, 'candidate.db');
    database = createDatabase(activePath, 'Current championship');
    const candidateDatabase = createDatabase(candidatePath, 'Candidate championship');
    candidateDatabase.close();
    const gateway = new SqliteDatabaseBackupGateway(database, activePath, directory, 41);
    const inspected = await gateway.inspect(candidatePath);
    await gateway.stageRestore(candidatePath, inspected.sha256);

    const staged = new Database(join(directory, PENDING_RESTORE_DATABASE));
    staged.prepare('UPDATE championships SET name = ?').run('Tampered championship');
    staged.close();
    database.close();
    database = undefined;

    const applied = applyPendingDatabaseRestoreSync(activePath, directory);

    expect(applied).toMatchObject({ applied: false, error: expect.stringContaining('digest') });
    expect(existsSync(join(directory, PENDING_RESTORE_MARKER))).toBe(true);
    const active = new Database(activePath, { readonly: true });
    expect(active.prepare('SELECT name FROM championships').pluck().get()).toBe('Current championship');
    active.close();
  });
});

function createDatabase(path: string, championshipName: string): Database.Database {
  const value = new Database(path);
  value.exec(`
    CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO schema_meta (key, value) VALUES ('version', '41');
    CREATE TABLE championships (id TEXT PRIMARY KEY, name TEXT NOT NULL);
  `);
  value.prepare('INSERT INTO championships (id, name) VALUES (?, ?)').run(crypto.randomUUID(), championshipName);
  return value;
}
