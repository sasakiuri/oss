// SPDX-License-Identifier: Apache-2.0
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { appendPrivateLog, privateLogSize } from '../src/privateLog';

describe('private logs', () => {
  let root: string;
  let directory: string;
  let file: string;
  const mode = (name: string) => statSync(name).mode & 0o777;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'saika-log-'));
    directory = join(root, 'logs');
    file = join(directory, 'sample.csv');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('writes the header once even if an empty file was prepared earlier', () => {
    expect(privateLogSize(file)).toBe(0);
    appendPrivateLog(file, 'a\n', 'name\n');
    appendPrivateLog(file, 'b\n', 'name\n');
    expect(readFileSync(file, 'utf8')).toBe('name\na\nb\n');
    expect(privateLogSize(file)).toBe(9);
  });

  it.skipIf(process.platform === 'win32')('creates private logs and tightens a legacy file before rotation', () => {
    appendPrivateLog(file, 'first');
    expect(mode(directory)).toBe(0o700);
    expect(mode(file)).toBe(0o600);
    chmodSync(file, 0o755);
    expect(privateLogSize(file)).toBe(5);
    expect(mode(file)).toBe(0o600);
    expect(readFileSync(file, 'utf8')).toBe('first');
  });

  it.for(['hard', 'symbolic', 'directory'])('does not append or chmod through a %s link', (kind, context) => {
    if (kind !== 'hard' && process.platform === 'win32') context.skip();
    const original = join(root, 'sample.csv');
    writeFileSync(original, 'original', { mode: 0o644 });
    const before = mode(original);
    if (kind === 'directory') symlinkSync(root, directory, 'dir');
    else {
      mkdirSync(directory);
      (kind === 'hard' ? linkSync : symlinkSync)(original, file);
    }
    expect(() => appendPrivateLog(file, 'private')).toThrow();
    expect(() => privateLogSize(file)).toThrow();
    expect(readFileSync(original, 'utf8')).toBe('original');
    expect(mode(original)).toBe(before);
  });
});
