// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { replaceFile, replaceFileSync } from '../src/replaceFile';

const faults = vi.hoisted(() => ({
  renameErrors: [] as string[],
  renameCalls: 0,
  beforeRemove: vi.fn<(path: unknown) => void>(),
  directorySync: false,
  observedWriteModes: [] as number[],
  recordWriteModes: false,
}));

function takeRenameFault() {
  faults.renameCalls += 1;
  const code = faults.renameErrors.shift();
  if (code === 'NO_CODE') throw new Error('simulated rename failure without a code');
  if (code) throw Object.assign(new Error(`${code}: simulated rename failure`), { code });
}

function directoryFault(flags: unknown) {
  if (faults.directorySync && flags === 'r') throw new Error('Simulated directory sync failure');
}

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, randomUUID: vi.fn(actual.randomUUID) };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    mkdir: vi.fn(actual.mkdir),
    rename: async (...args: Parameters<typeof actual.rename>) => {
      takeRenameFault();
      return actual.rename(...args);
    },
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      faults.beforeRemove(args[0]);
      return actual.unlink(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      directoryFault(args[1]);
      return actual.open(...args);
    },
  };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      takeRenameFault();
      return actual.renameSync(...args);
    },
    rmSync: (...args: Parameters<typeof actual.rmSync>) => {
      // The test directory itself is removed recursively during teardown.
      if (!args[1]?.recursive) faults.beforeRemove(args[0]);
      return actual.rmSync(...args);
    },
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      directoryFault(args[1]);
      return actual.openSync(...args);
    },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (faults.recordWriteModes && typeof args[0] === 'number') {
        faults.observedWriteModes.push(actual.fstatSync(args[0]).mode & 0o777);
      }
      const result = actual.writeFileSync(...args);
      if (faults.recordWriteModes && typeof args[0] === 'string') {
        faults.observedWriteModes.push(actual.statSync(args[0]).mode & 0o777);
      }
      return result;
    },
  };
});

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
function runAs(platform: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform });
}

let directory: string;
let file: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'saika-replace-file-'));
  file = join(directory, 'state.json');
});

afterEach(() => {
  faults.renameErrors = [];
  faults.renameCalls = 0;
  faults.beforeRemove.mockReset();
  faults.directorySync = false;
  faults.observedWriteModes = [];
  faults.recordWriteModes = false;
  Object.defineProperty(process, 'platform', originalPlatform);
  rmSync(directory, { recursive: true, force: true });
});

const variants = [
  ['replaceFile', replaceFile],
  ['replaceFileSync', async (...args: Parameters<typeof replaceFileSync>) => replaceFileSync(...args)],
] as const;

it('creates a missing parent again without requesting it on every save', async () => {
  const parent = join(directory, 'nested');
  const target = join(parent, 'state.json');
  vi.mocked(mkdir).mockClear();
  await replaceFile(target, 'initial', { mode: 0o600 });
  await replaceFile(target, 'second', { mode: 0o600 });
  await replaceFile(target, 'third');
  expect(mkdir).toHaveBeenCalledOnce();
  expect(readFileSync(target, 'utf8')).toBe('third');

  rmSync(parent, { recursive: true });
  await replaceFile(target, 'recreated');
  expect(mkdir).toHaveBeenCalledTimes(2);
  expect(readFileSync(target, 'utf8')).toBe('recreated');
});

it('reports a non-directory parent without touching the existing file', async () => {
  writeFileSync(file, 'existing');
  await expect(replaceFile(join(file, 'state.json'), 'next')).rejects.toThrow();
  expect(readFileSync(file, 'utf8')).toBe('existing');
  expect(faults.renameCalls).toBe(0);
});

describe.each(variants)('%s', (_name, replace) => {
  it('leaves an existing temporary file alone if exclusive creation fails', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const occupied = file + '.' + id + '.tmp';
    writeFileSync(file, 'original');
    writeFileSync(occupied, 'another writer');
    vi.mocked(randomUUID).mockReturnValueOnce(id);

    await expect(replace(file, 'replacement')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(file, 'utf8')).toBe('original');
    expect(readFileSync(occupied, 'utf8')).toBe('another writer');
    expect(faults.renameCalls).toBe(0);
  });

  it('creates missing directories and leaves only the replaced file', async () => {
    const nested = join(directory, 'a', 'b', 'state.json');
    await expect(replace(nested, 'first')).resolves.toEqual({ durable: true });
    await expect(replace(nested, new TextEncoder().encode('second'))).resolves.toEqual({ durable: true });
    expect(readFileSync(nested, 'utf8')).toBe('second');
    expect(readdirSync(join(directory, 'a', 'b'))).toEqual(['state.json']);
  });

  it.skipIf(originalPlatform.value === 'win32')('applies the given mode or keeps the replaced file mode', async () => {
    await replace(file, 'owner only', { mode: 0o600 });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    chmodSync(file, 0o640);
    await replace(file, 'kept');
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it('keeps the previous file and removes the temporary file when the rename fails', async () => {
    writeFileSync(file, 'previous');
    runAs('linux');
    faults.renameErrors = ['EPERM'];
    await expect(async () => replace(file, 'next')).rejects.toThrow('EPERM');
    expect(faults.renameCalls).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe('previous');
    expect(readdirSync(directory)).toEqual(['state.json']);
  });

  it('reports the original rename error even when cleanup cannot remove the temporary file', async () => {
    const id = '00000000-0000-4000-8000-000000000002';
    const temporary = file + '.' + id + '.tmp';
    vi.mocked(randomUUID).mockReturnValueOnce(id);
    writeFileSync(file, 'previous');
    faults.renameErrors = ['ENOSPC'];
    faults.beforeRemove.mockImplementationOnce(() => {
      throw new Error('cleanup refused');
    });

    await expect(replace(file, 'next')).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(faults.beforeRemove).toHaveBeenCalledExactlyOnceWith(temporary);
    expect(readFileSync(file, 'utf8')).toBe('previous');
    expect(readFileSync(temporary, 'utf8')).toBe('next');
  });

  it.skipIf(originalPlatform.value === 'win32' || process.getuid?.() === 0)(
    'reports a failure to read the replaced file mode',
    async () => {
      const locked = join(directory, 'locked');
      mkdirSync(locked, { mode: 0o600 });
      try {
        await expect(async () => replace(join(locked, 'state.json'), 'x')).rejects.toThrow(
          expect.objectContaining({ code: 'EACCES' }),
        );
      } finally {
        chmodSync(locked, 0o700);
      }
      expect(readdirSync(locked)).toEqual([]);
    },
  );

  it('retries a rename that Windows refuses briefly, then gives up', async () => {
    runAs('win32');
    faults.renameErrors = ['EPERM', 'EBUSY', 'EACCES'];
    await expect(replace(file, 'retried')).resolves.toEqual({ durable: true });
    expect(faults.renameCalls).toBe(4);
    expect(readFileSync(file, 'utf8')).toBe('retried');

    faults.renameCalls = 0;
    faults.renameErrors = Array.from({ length: 10 }, () => 'EBUSY');
    await expect(async () => replace(file, 'refused')).rejects.toThrow('EBUSY');
    expect(faults.renameCalls).toBe(5);
    expect(readFileSync(file, 'utf8')).toBe('retried');
    expect(readdirSync(directory)).toEqual(['state.json']);

    faults.renameCalls = 0;
    faults.renameErrors = ['ENOSPC'];
    await expect(async () => replace(file, 'full')).rejects.toThrow('ENOSPC');
    expect(faults.renameCalls).toBe(1);
  });

  it('does not retry an error without a code', async () => {
    runAs('win32');
    faults.renameErrors = ['NO_CODE'];
    await expect(async () => replace(file, 'next')).rejects.toThrow('without a code');
    expect(faults.renameCalls).toBe(1);
    expect(readdirSync(directory)).toEqual([]);
  });

  it.skipIf(originalPlatform.value === 'win32')(
    'reports an unconfirmed directory flush after the file was replaced',
    async () => {
      faults.directorySync = true;
      const result = await replace(file, 'replaced');
      expect(result).toEqual({ durable: false, error: expect.objectContaining({ message: expect.any(String) }) });
      expect(readFileSync(file, 'utf8')).toBe('replaced');
    },
  );
});

describe('replaceFileSync permission preservation', () => {
  it.skipIf(originalPlatform.value === 'win32')(
    'applies the preserved file mode to the temporary file before writing content',
    () => {
      for (const expectedMode of [0o600, 0o660]) {
        writeFileSync(file, 'secret-v1');
        chmodSync(file, expectedMode);
        faults.observedWriteModes = [];
        faults.recordWriteModes = true;
        try {
          replaceFileSync(file, 'secret-v2');
        } finally {
          faults.recordWriteModes = false;
        }
        expect(faults.observedWriteModes).toEqual([expectedMode]);
        expect(statSync(file).mode & 0o777).toBe(expectedMode);
      }
    },
  );
});
