// SPDX-License-Identifier: Apache-2.0
/**
 * Backup inspection and startup restore read the same database facts (integrity check, schema version) but
 * judge them differently and report their own messages.
 */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyPendingDatabaseRestoreSync } from '@/main/modules/operational-archives/infra/PendingDatabaseRestoreCoordinator';
import { withRegularFile } from '@/main/modules/operational-archives/infra/restoreFiles';
import {
  PENDING_RESTORE_DATABASE,
  PENDING_RESTORE_MARKER,
  SqliteDatabaseBackupGateway,
} from '@/main/modules/operational-archives/infra/SqliteDatabaseBackupGateway';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync), rmSync: vi.fn(fs.rmSync) };
});
vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});

let directory: string;
const databases: Database.Database[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'saika-inspection-'));
});
afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  await rm(directory, { recursive: true, force: true });
});

const INDEX_MARKER = 'index-marker-one';

/** Writes a closed database file; `corruptIndex` breaks one index entry so the integrity check fails. */
function writeDatabase(path: string, schemaVersion: string | null, options: { corruptIndex?: boolean } = {}): void {
  const database = new Database(path);
  database.exec(`
    CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE championships (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    INSERT INTO championships (id, name) VALUES ('championship-1', 'Candidate championship');
    CREATE TABLE notes (text TEXT);
    CREATE INDEX notes_text ON notes (text);
  `);
  if (schemaVersion !== null) {
    database.prepare("INSERT INTO schema_meta (key, value) VALUES ('version', ?)").run(schemaVersion);
  }
  database.prepare('INSERT INTO notes (text) VALUES (?)').run(INDEX_MARKER);
  database.close();
  if (!options.corruptIndex) return;
  const bytes = readFileSync(path);
  const marker = Buffer.from(INDEX_MARKER);
  const indexEntry = bytes.indexOf(marker, bytes.indexOf(marker) + 1);
  bytes[indexEntry + marker.length - 1] = 'z'.charCodeAt(0);
  writeFileSync(path, bytes);
}

function gateway(): SqliteDatabaseBackupGateway {
  const activePath = join(directory, 'saika.db');
  writeDatabase(activePath, '41');
  const database = new Database(activePath);
  databases.push(database);
  return new SqliteDatabaseBackupGateway(database, activePath, directory, 41);
}

/** Stages `path` as the pending restore with a marker that matches its current bytes. */
function stage(path: string, schemaVersion: number): void {
  const bytes = readFileSync(path);
  writeFileSync(join(directory, PENDING_RESTORE_DATABASE), bytes);
  writeFileSync(
    join(directory, PENDING_RESTORE_MARKER),
    `${JSON.stringify({
      sourceFileName: 'candidate.db',
      stagedSha256: createHash('sha256').update(bytes).digest('hex'),
      schemaVersion,
      stagedAt: '2026-09-02T06:00:00.000Z',
      recoveryCopyWillBeCreated: true,
      pendingFileName: PENDING_RESTORE_DATABASE,
    })}\n`,
  );
}

describe('backup inspection', () => {
  it('closes a different file returned by open before streaming any data', async () => {
    const candidate = join(directory, 'candidate.db');
    const other = join(directory, 'other.db');
    writeDatabase(candidate, '41');
    writeDatabase(other, '28');
    const backups = gateway();
    const before = readdirSync(directory).sort();
    const replacement = await open(other, 'r');
    const stream = vi.spyOn(replacement, 'createReadStream');
    vi.mocked(open).mockResolvedValueOnce(replacement);

    await expect(backups.inspect(candidate)).rejects.toThrow('The selected backup changed while opening it');
    expect(stream).not.toHaveBeenCalled();
    expect(replacement.fd).toBe(-1);
    expect(readdirSync(directory).sort()).toEqual(before);
    await expect(backups.inspect(candidate)).resolves.toMatchObject({ integrityOk: true, schemaVersion: 41 });
  });

  it('reports a failed integrity check as a fact instead of an error', async () => {
    const candidate = join(directory, 'candidate.db');
    writeDatabase(candidate, '41', { corruptIndex: true });

    const inspection = await gateway().inspect(candidate);

    expect(inspection).toMatchObject({ integrityOk: false, schemaVersion: 41, championshipCount: 1 });
  });

  it.each([
    ['a missing version row', null],
    ['a version with a leading zero', '041'],
    ['a non-numeric version', 'v41'],
  ])('rejects %s', async (_case, version) => {
    const candidate = join(directory, 'candidate.db');
    writeDatabase(candidate, version);

    await expect(gateway().inspect(candidate)).rejects.toThrow(
      new Error('The selected file has no valid Saika schema version'),
    );
  });
});

describe('startup restore checks', () => {
  function apply() {
    return applyPendingDatabaseRestoreSync(join(directory, 'saika.db'), directory);
  }

  it('closes a mismatched restore file without handing its descriptor to the reader', () => {
    const candidate = join(directory, 'candidate.db');
    const other = join(directory, 'other.db');
    writeDatabase(candidate, '41');
    writeDatabase(other, '28');
    const replacement = openSync(other, 'r');
    vi.mocked(openSync).mockReturnValueOnce(replacement);
    const read = vi.fn();

    expect(() => withRegularFile(candidate, read)).toThrow('A restore path must be a single regular file');
    expect(read).not.toHaveBeenCalled();
    expect(() => fstatSync(replacement)).toThrow(expect.objectContaining({ code: 'EBADF' }));
  });

  it.each([true, false])(
    'rolls back and can retry when the marker cannot be removed (prior database %s)',
    (hasPrior) => {
      const active = join(directory, 'saika.db');
      const candidate = join(directory, 'candidate.db');
      const marker = join(directory, PENDING_RESTORE_MARKER);
      const pending = join(directory, PENDING_RESTORE_DATABASE);
      writeDatabase(candidate, '41');
      stage(candidate, 41);
      if (hasPrior) writeDatabase(active, '28');
      const prior = hasPrior ? readFileSync(active) : null;
      const selected = readFileSync(candidate);
      const originalMarker = readFileSync(marker);
      const before = readdirSync(directory).sort();
      let installed: Buffer | undefined;
      vi.mocked(rmSync).mockImplementationOnce((path) => {
        if (path === marker) installed = readFileSync(active);
        throw new Error('marker removal refused');
      });

      expect(apply()).toEqual({ applied: false, error: 'marker removal refused' });
      expect(installed).toEqual(selected);
      expect(readdirSync(directory).sort()).toEqual(before);
      expect(existsSync(active) ? readFileSync(active) : null).toEqual(prior);
      expect(readFileSync(marker)).toEqual(originalMarker);
      expect(readFileSync(pending)).toEqual(selected);

      const retry = apply();
      expect(retry.applied).toBe(true);
      expect(readFileSync(active)).toEqual(selected);
      expect(retry.recoveryPath ? readFileSync(retry.recoveryPath) : null).toEqual(prior);
      expect(existsSync(marker)).toBe(false);
      expect(apply()).toEqual({ applied: false });
    },
  );

  it.each([true, false])('leaves another writer’s replacement intact (valid candidate %s)', (valid) => {
    const candidate = join(directory, 'candidate.db');
    writeDatabase(candidate, '41', { corruptIndex: !valid });
    stage(candidate, 41);
    const other = join(directory, 'saika.db.restore-new');
    writeFileSync(other, 'earlier file');
    expect(apply().applied).toBe(valid);
    expect(readFileSync(other, 'utf8')).toBe('earlier file');
    expect(readdirSync(directory).filter((file) => file.startsWith('.saika-restore-'))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('keeps the replacement and the recovery database private', () => {
    const candidate = join(directory, 'candidate.db');
    const active = join(directory, 'saika.db');
    writeDatabase(active, '41');
    writeDatabase(candidate, '41');
    stage(candidate, 41);
    chmodSync(active, 0o644);
    chmodSync(join(directory, PENDING_RESTORE_DATABASE), 0o644);
    const restored = apply();
    expect(restored.applied).toBe(true);
    expect(statSync(active).mode & 0o777).toBe(0o600);
    expect(statSync(restored.recoveryPath!).mode & 0o777).toBe(0o600);
  });

  it.each([PENDING_RESTORE_MARKER, PENDING_RESTORE_DATABASE, 'saika.db'])('refuses a hard link at %s', (name) => {
    const candidate = join(directory, 'candidate.db');
    const active = join(directory, 'saika.db');
    writeDatabase(active, '41');
    writeDatabase(candidate, '41');
    stage(candidate, 41);
    linkSync(join(directory, name), join(directory, 'alias'));
    const before = readFileSync(active);
    expect(apply()).toMatchObject({ applied: false, error: expect.stringContaining('regular file') });
    expect(readFileSync(active)).toEqual(before);
    expect(existsSync(join(directory, PENDING_RESTORE_MARKER))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('does not follow a staged database symlink', () => {
    const candidate = join(directory, 'candidate.db');
    const pending = join(directory, PENDING_RESTORE_DATABASE);
    writeDatabase(candidate, '41');
    stage(candidate, 41);
    renameSync(pending, join(directory, 'previous.db'));
    symlinkSync(candidate, pending);
    expect(apply()).toMatchObject({ applied: false, error: expect.stringContaining('regular file') });
    expect(existsSync(join(directory, 'saika.db'))).toBe(false);
    expect(existsSync(pending)).toBe(true);
  });

  it.each(['-wal', '-shm', '-journal'])('refuses a detached %s file at the restore destination', (suffix) => {
    const candidate = join(directory, 'candidate.db');
    const file = join(directory, 'saika.db' + suffix);
    writeDatabase(candidate, '41');
    stage(candidate, 41);
    writeFileSync(file, 'orphan');
    expect(apply()).toMatchObject({ applied: false, error: expect.stringContaining('sidecar') });
    expect(readFileSync(file, 'utf8')).toBe('orphan');
    expect(existsSync(join(directory, 'saika.db'))).toBe(false);
    expect(existsSync(join(directory, PENDING_RESTORE_MARKER))).toBe(true);
  });

  it('refuses a staged database that fails its integrity check', () => {
    const candidate = join(directory, 'candidate.db');
    writeDatabase(candidate, '41', { corruptIndex: true });
    stage(candidate, 41);

    expect(apply()).toEqual({ applied: false, error: 'The staged database failed its startup integrity check' });
    expect(existsSync(join(directory, PENDING_RESTORE_MARKER))).toBe(true);
  });

  it('keeps a busy WAL database and its uncheckpointed changes in place', () => {
    const candidate = join(directory, 'candidate.db');
    const active = join(directory, 'saika.db');
    writeDatabase(active, '41');
    writeDatabase(candidate, '41');
    stage(candidate, 41);
    const writer = new Database(active);
    databases.push(writer);
    writer.pragma('journal_mode = WAL');
    writer.exec("UPDATE championships SET name = 'Active'; BEGIN IMMEDIATE");
    expect(apply()).toMatchObject({ applied: false, error: expect.stringMatching(/busy|locked/) });
    writer.exec('ROLLBACK');
    const reader = new Database(active, { readonly: true });
    databases.push(reader);
    expect(reader.prepare('SELECT name FROM championships').pluck().get()).toBe('Active');
    expect(existsSync(join(directory, PENDING_RESTORE_MARKER))).toBe(true);
  });

  it('preserves all bytes across multiple copy buffers', () => {
    const candidate = join(directory, 'candidate.db');
    writeDatabase(candidate, '41');
    const database = new Database(candidate);
    database.exec('INSERT INTO notes (text) VALUES (zeroblob(1100000))');
    database.close();
    stage(candidate, 41);
    expect(apply().applied).toBe(true);
    expect(readFileSync(join(directory, 'saika.db')).equals(readFileSync(candidate))).toBe(true);
  });

  it('rejects an oversized marker before attempting to parse its contents', async () => {
    const marker = join(directory, PENDING_RESTORE_MARKER);
    writeFileSync(marker, ' '.repeat(65537));
    expect(apply()).toMatchObject({ applied: false, error: expect.stringContaining('too large') });
    await expect(gateway().getPendingRestore()).rejects.toThrow('too large');
    expect(existsSync(marker)).toBe(true);
  });

  it.each(['duplicate key', 'invalid text', 'coerced digest'])(
    'rejects the same invalid marker during inspection and startup (%s)',
    async (kind) => {
      const candidate = join(directory, 'candidate.db');
      const marker = join(directory, PENDING_RESTORE_MARKER);
      writeDatabase(candidate, '41');
      stage(candidate, 41);
      const json = readFileSync(marker, 'utf8');
      const invalid = {
        'duplicate key': Buffer.from(`{"schem\\u0061Version":3,${json.slice(1)}`),
        'invalid text': Buffer.from(json.replace('candidate.db', '\u00ff'), 'latin1'),
        'coerced digest': Buffer.from(json.replace(/"stagedSha256":"(\w+)"/, '"stagedSha256":["$1"]')),
      };
      const contents = invalid[kind as keyof typeof invalid];
      writeFileSync(marker, contents);
      expect(apply()).toMatchObject({ applied: false, error: expect.stringContaining('marker is invalid') });
      expect(existsSync(join(directory, 'saika.db'))).toBe(false);
      const backups = gateway();
      await expect(backups.getPendingRestore()).rejects.toThrow('marker is invalid');
      await expect(backups.cancelPendingRestore()).rejects.toThrow('marker is invalid');
      expect(readFileSync(marker)).toEqual(contents);
      expect(readFileSync(join(directory, PENDING_RESTORE_DATABASE))).toEqual(readFileSync(candidate));
    },
  );

  it('does not read or clear a linked marker through the backup gateway', async () => {
    const candidate = join(directory, 'candidate.db');
    writeDatabase(candidate, '41');
    stage(candidate, 41);
    const marker = join(directory, PENDING_RESTORE_MARKER);
    linkSync(marker, join(directory, 'alias'));
    const backups = gateway();
    await expect(backups.getPendingRestore()).rejects.toThrow('regular file');
    await expect(backups.cancelPendingRestore()).rejects.toThrow('regular file');
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(join(directory, PENDING_RESTORE_DATABASE))).toBe(true);
  });

  it.each([2, 999999])('rejects unsupported schema %i even when the marker matches', (version) => {
    const candidate = join(directory, 'candidate.db');
    writeDatabase(candidate, String(version));
    stage(candidate, version);
    expect(apply()).toMatchObject({ applied: false, error: expect.stringContaining('unsupported') });
    expect(existsSync(join(directory, 'saika.db'))).toBe(false);
    expect(existsSync(join(directory, PENDING_RESTORE_MARKER))).toBe(true);
  });

  it('keeps file contents out of a malformed marker diagnostic', async () => {
    const marker = join(directory, PENDING_RESTORE_MARKER);
    writeFileSync(marker, 'private-marker-data');
    const result = apply();
    expect(result.applied).toBe(false);
    expect(result.error).toContain('marker is invalid');
    expect(result.error).not.toContain('private-marker-data');
    await expect(gateway().getPendingRestore()).rejects.toThrow(/^The pending database restore marker is invalid$/);
    expect(readFileSync(marker, 'utf8')).toBe('private-marker-data');
  });

  it.each([
    ['a different version', '42'],
    ['a missing version row', null],
  ])('refuses a staged database with %s', (_case, version) => {
    const candidate = join(directory, 'candidate.db');
    writeDatabase(candidate, version);
    stage(candidate, 41);

    expect(apply()).toEqual({
      applied: false,
      error: 'The staged database schema changed after it was selected',
    });
  });

  it('accepts a staged version that equals the marker numerically', () => {
    const candidate = join(directory, 'candidate.db');
    writeDatabase(candidate, '041');
    stage(candidate, 41);

    expect(apply()).toMatchObject({ applied: true, sourceFileName: 'candidate.db' });
  });
});
