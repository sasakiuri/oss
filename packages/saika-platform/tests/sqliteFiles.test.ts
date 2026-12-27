// SPDX-License-Identifier: Apache-2.0
import {
  chmodSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { prepareSqliteFiles } from '../src/sqliteFiles';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, lstatSync: vi.fn(actual.lstatSync), openSync: vi.fn(actual.openSync) };
});

describe('SQLite startup paths', () => {
  let directory: string;
  let path: string;
  const mode = (name: string) => statSync(name).mode & 0o777;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'saika-sqlite-'));
    path = join(directory, 'main.db');
  });
  afterEach(() => {
    vi.resetAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  it.each([':memory:', ''])('leaves SQLite special name %j entirely to the driver', (name) => {
    vi.mocked(lstatSync).mockImplementation(() => {
      throw new Error('unexpected file lookup');
    });
    prepareSqliteFiles(name);
    expect(lstatSync).not.toHaveBeenCalled();
    expect(openSync).not.toHaveBeenCalled();
  });

  it('creates a file once and preserves its contents on restart', () => {
    prepareSqliteFiles(path);
    expect(statSync(path).size).toBe(0);
    writeFileSync(path, 'existing');
    prepareSqliteFiles(path);
    expect(readFileSync(path, 'utf8')).toBe('existing');
  });

  it.skipIf(process.platform === 'win32')('creates the database with owner access only', () => {
    prepareSqliteFiles(path);
    expect(mode(path)).toBe(0o600);
  });

  it('never prepares a different name than SQLite will open', () => {
    expect(() => prepareSqliteFiles(path + ' ')).toThrow('whitespace');
    expect(readdirSync(directory)).toEqual([]);
  });

  it.each(['-journal', '-wal', '-shm'])('leaves a detached %s file untouched', (suffix) => {
    writeFileSync(path + suffix, 'earlier');
    expect(() => prepareSqliteFiles(path)).toThrow('sidecar');
    expect(readFileSync(path + suffix, 'utf8')).toBe('earlier');
    expect(readdirSync(directory)).toEqual(['main.db' + suffix]);
  });

  it('refuses a directory in place of a database', () => {
    mkdirSync(path);
    expect(() => prepareSqliteFiles(path)).toThrow('regular file');
  });

  it('checks the database and sidecars on Windows without opening files for a POSIX permission change', () => {
    writeFileSync(path, 'private');
    chmodSync(path, 0o644);
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
    try {
      prepareSqliteFiles(path);
      mkdirSync(path + '-wal');
      expect(() => prepareSqliteFiles(path)).toThrow('regular file');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(openSync).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('closes a replaced file without changing its permissions', async () => {
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    writeFileSync(path, 'original');
    chmodSync(path, 0o644);
    const saved = path + '.original';
    let descriptor = -1;
    vi.mocked(openSync).mockImplementationOnce((name, flags, mode) => {
      renameSync(path, saved);
      writeFileSync(path, 'replacement');
      chmodSync(path, 0o640);
      descriptor = fs.openSync(name, flags, mode);
      return descriptor;
    });
    expect(() => prepareSqliteFiles(path)).toThrow('SQLite file changed');
    expect(descriptor).toBeGreaterThanOrEqual(0);
    expect(() => fstatSync(descriptor)).toThrow(expect.objectContaining({ code: 'EBADF' }));
    expect(mode(saved)).toBe(0o644);
    expect(mode(path)).toBe(0o640);
  });

  it.each(['', '-journal', '-wal', '-shm'])('rejects linked data in main.db%s before opening it', (suffix) => {
    writeFileSync(path, 'active');
    const other = join(directory, 'other');
    if (!suffix) linkSync(path, other);
    else {
      writeFileSync(other, 'sidecar');
      linkSync(other, path + suffix);
    }
    expect(() => prepareSqliteFiles(path)).toThrow('regular file');
    expect(readFileSync(path, 'utf8')).toBe('active');
    expect(readFileSync(other, 'utf8')).toBe(suffix ? 'sidecar' : 'active');
  });

  it.skipIf(process.platform === 'win32')('checks all links before changing a single file mode', () => {
    const other = join(directory, 'other');
    writeFileSync(path, 'active');
    writeFileSync(other, 'private');
    chmodSync(path, 0o644);
    chmodSync(other, 0o640);
    symlinkSync(other, path + '-journal');
    expect(() => prepareSqliteFiles(path)).toThrow('regular file');
    expect(mode(path)).toBe(0o644);
    expect(mode(other)).toBe(0o640);
  });

  it.skipIf(process.platform === 'win32')('removes public access without granting owner write permission', () => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      writeFileSync(path + suffix, 'private');
      chmodSync(path + suffix, suffix ? 0o666 : 0o444);
    }
    prepareSqliteFiles(path);
    expect(mode(path)).toBe(0o400);
    for (const suffix of ['-wal', '-shm', '-journal']) expect(mode(path + suffix)).toBe(0o600);
  });
});
