// SPDX-License-Identifier: Apache-2.0
import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseManager } from '@/main/infrastructure/database/DatabaseManager';

describe('Director database files', () => {
  let directory: string;
  let path: string;
  let manager: DatabaseManager | undefined;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'saika-director-db-'));
    path = join(directory, 'saika.db');
  });
  afterEach(() => {
    manager?.close();
    manager = undefined;
    rmSync(directory, { recursive: true, force: true });
  });

  it('loads a native SQLite build with the 3.54 security fixes', () => {
    manager = new DatabaseManager(path);
    const db = manager.getDatabase();
    const version = db.prepare<[], { version: string }>('SELECT sqlite_version() AS version').get()?.version ?? '';
    const [major = 0, minor = 0] = version.split('.').map(Number);
    expect(major > 3 || (major === 3 && minor >= 54), `SQLite ${version}`).toBe(true);
  });

  it('opens the current schema with untrusted schema features disabled', () => {
    manager = new DatabaseManager(path);
    const database = manager.getDatabase();
    expect(database.pragma('trusted_schema', { simple: true })).toBe(0);
    expect(database.pragma('integrity_check', { simple: true })).toBe('ok');
  });

  it.skipIf(process.platform === 'win32')('restricts the database and its WAL files before use', () => {
    writeFileSync(path, '');
    chmodSync(path, 0o644);
    manager = new DatabaseManager(path);
    for (const suffix of ['', '-wal', '-shm']) expect(statSync(path + suffix).mode & 0o777).toBe(0o600);
  });

  it('refuses to migrate another file through a hard link', () => {
    const file = join(directory, 'other');
    writeFileSync(file, '');
    linkSync(file, path);
    expect(() => {
      manager = new DatabaseManager(path);
    }).toThrow('regular file');
    expect(readFileSync(file)).toHaveLength(0);
  });
});
