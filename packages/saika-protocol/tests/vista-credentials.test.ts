// SPDX-License-Identifier: Apache-2.0
import {
  chmodSync,
  existsSync,
  fstatSync,
  linkSync,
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

import { loadVistaCredentials, rotateVistaCredentials } from '../src/vista-node/credentials';

const afterStat = vi.hoisted(() => vi.fn<() => void>());

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    fstatSync: (...args: Parameters<typeof fs.fstatSync>) => {
      const stat = fs.fstatSync(...args);
      afterStat();
      return stat;
    },
    linkSync: vi.fn(fs.linkSync),
    openSync: vi.fn(fs.openSync),
    renameSync: vi.fn(fs.renameSync),
    writeFileSync: vi.fn(fs.writeFileSync),
  };
});

vi.mock('node:crypto', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:crypto')>()),
  randomUUID: () => '00000000-0000-4000-8000-000000000001',
}));

describe('Vista pairing credentials on disk', () => {
  const existing = { sourceId: 'device', secret: 'x'.repeat(32) };
  let directory: string;
  let file: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'vista-pairing-'));
    file = join(directory, 'credentials.json');
  });

  afterEach(() => {
    vi.resetAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  it.each(['null', 'unclosed-secret-fragment', '{"sourceId":"device","secret":"short"}'])(
    'reports invalid input without passing document contents into the connection error',
    (contents) => {
      writeFileSync(file, contents);
      expect(() => loadVistaCredentials(file)).toThrow(/^Invalid Vista credentials$/);
      expect(readFileSync(file, 'utf8')).toBe(contents);
    },
  );

  it('refuses ambiguous or malformed credentials without logging or replacing them', () => {
    const valid = existing;
    const json = JSON.stringify(valid);
    for (const input of [
      JSON.stringify({ ...valid, extension: 'x'.repeat(256 * 1024) }),
      JSON.stringify({ ...valid, sourceId: '   ' }),
      JSON.stringify({ ...valid, secret: ' '.repeat(43) }),
      JSON.stringify({ ...valid, secret: 'x'.repeat(257) }),
      `{"secr\\u0065t":"${'a'.repeat(43)}",${json.slice(1)}`,
      Buffer.concat([Buffer.from('{"sourceId":"'), Buffer.from([0xff]), Buffer.from(`","secret":"${valid.secret}"}`)]),
    ]) {
      writeFileSync(file, input);
      expect(() => loadVistaCredentials(file)).toThrow(/^Invalid Vista credentials$/);
      expect(() => rotateVistaCredentials(file)).toThrow(/^Invalid Vista credentials$/);
      expect(readFileSync(file).equals(Buffer.from(input))).toBe(true);
    }
    expect(readdirSync(directory)).toEqual(['credentials.json']);
  });

  it.each(['grows', 'shrinks'])('does not rotate a credential file that %s after the size check', (change) => {
    const json = JSON.stringify(existing);
    const before = change === 'grows' ? json : json + ' ';
    const after = change === 'grows' ? json + ' ' : json;
    writeFileSync(file, before);
    afterStat.mockImplementationOnce(() => writeFileSync(file, after));
    expect(() => rotateVistaCredentials(file)).toThrow(/^Invalid Vista credentials$/);
    expect(readFileSync(file, 'utf8')).toBe(after);
    expect(readdirSync(directory)).toEqual(['credentials.json']);
  });

  it('reads exactly the byte limit and rejects one extra byte', () => {
    const json = JSON.stringify(existing).padEnd(256 * 1024, ' ');
    writeFileSync(file, json);
    expect(loadVistaCredentials(file)).toEqual(existing);
    writeFileSync(file, json + ' ');
    expect(() => loadVistaCredentials(file)).toThrow(/^Invalid Vista credentials$/);
  });

  it('closes the descriptor and leaves a replacement untouched if identity changes during open', async () => {
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    writeFileSync(file, JSON.stringify(existing));
    const replacement = JSON.stringify({ ...existing, sourceId: 'replacement' });
    let descriptor = -1;
    vi.mocked(openSync).mockImplementationOnce((name, flags, mode) => {
      renameSync(file, file + '.previous');
      writeFileSync(file, replacement);
      descriptor = fs.openSync(name, flags, mode);
      return descriptor;
    });
    expect(() => rotateVistaCredentials(file)).toThrow('Vista credentials changed while opening');
    expect(descriptor).toBeGreaterThanOrEqual(0);
    expect(() => fstatSync(descriptor)).toThrow(expect.objectContaining({ code: 'EBADF' }));
    expect(readFileSync(file, 'utf8')).toBe(replacement);
  });

  it('propagates a failed first installation and removes its staged file', () => {
    const failure = Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    vi.mocked(linkSync).mockImplementationOnce(() => {
      throw failure;
    });
    expect(() => loadVistaCredentials(file)).toThrow(failure);
    expect(readdirSync(directory)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32').each(['symbolic', 'hard'])(
    'leaves the target and permissions of a %s link alone',
    (kind) => {
      const other = join(directory, 'other');
      writeFileSync(other, JSON.stringify(existing));
      chmodSync(other, 0o640);
      if (kind === 'symbolic') symlinkSync(other, file);
      else linkSync(other, file);
      expect(() => loadVistaCredentials(file)).toThrow();
      expect(() => rotateVistaCredentials(file)).toThrow();
      expect(statSync(other).mode & 0o777).toBe(0o640);
      expect(readFileSync(other, 'utf8')).toBe(JSON.stringify(existing));
    },
  );

  it.skipIf(process.platform === 'win32')('does not initialize through a dangling link', () => {
    const other = join(directory, 'other');
    symlinkSync(other, file);
    expect(() => loadVistaCredentials(file)).toThrow();
    expect(existsSync(other)).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it('never replaces or deletes an existing temporary file', () => {
    writeFileSync(file, JSON.stringify(existing));
    const reserved = `${file}.00000000-0000-4000-8000-000000000001.tmp`;
    writeFileSync(reserved, 'reserved');
    expect(() => rotateVistaCredentials(file)).toThrow();
    expect(readFileSync(reserved, 'utf8')).toBe('reserved');
    expect(loadVistaCredentials(file)).toEqual(existing);
  });

  it('cleans a partial write without touching the previous identity', () => {
    writeFileSync(file, JSON.stringify(existing));
    vi.mocked(writeFileSync).mockImplementationOnce((target) => {
      writeFileSync(target, 'partial');
      throw new Error('disk full');
    });
    expect(() => rotateVistaCredentials(file)).toThrow('disk full');
    expect(readdirSync(directory)).toEqual(['credentials.json']);
    expect(loadVistaCredentials(file)).toEqual(existing);
  });

  it('initializes once on storage without hard links', () => {
    vi.mocked(linkSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('no links'), { code: 'ENOTSUP' });
    });
    const first = loadVistaCredentials(file);
    expect(loadVistaCredentials(file)).toEqual(first);
    expect(readdirSync(directory)).toEqual(['credentials.json']);
  });

  it('removes its own staged secret when replacement fails and keeps the old pairing', () => {
    writeFileSync(file, JSON.stringify(existing));
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw new Error('replacement failed');
    });
    expect(() => rotateVistaCredentials(file)).toThrow('replacement failed');
    expect(readdirSync(directory)).toEqual(['credentials.json']);
    expect(loadVistaCredentials(file)).toEqual(existing);
  });

  it.each(['link', 'copy'])('keeps the first identity during concurrent initialization via %s', (method) => {
    if (method === 'copy') {
      vi.mocked(linkSync).mockImplementationOnce(() => {
        throw Object.assign(new Error('no links'), { code: 'ENOTSUP' });
      });
    }
    vi.mocked(writeFileSync).mockImplementationOnce((target, contents, options) => {
      writeFileSync(file, JSON.stringify(existing));
      writeFileSync(target, contents, options);
    });
    expect(loadVistaCredentials(file)).toEqual(existing);
    expect(readdirSync(directory)).toEqual(['credentials.json']);
    expect(loadVistaCredentials(file)).toEqual(existing);
  });
});
