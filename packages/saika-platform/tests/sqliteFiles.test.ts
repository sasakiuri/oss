// SPDX-License-Identifier: Apache-2.0
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { prepareSqliteFiles } from '../src/sqliteFiles';

describe('SQLite startup paths', () => {
  let directory: string;
  let path: string;
  const mode = (name: string) => statSync(name).mode & 0o777;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'saika-sqlite-'));
    path = join(directory, 'main.db');
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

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
