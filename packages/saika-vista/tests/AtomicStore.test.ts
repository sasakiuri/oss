// SPDX-License-Identifier: Apache-2.0
import { chmod, link, lstat, mkdtemp, open, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AtomicStore } from '../src/main/AtomicStore';

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, lstat: vi.fn(fs.lstat), open: vi.fn(fs.open) };
});

const schema = z.object({ secret: z.string() });
const saved = { secret: 'local-display-credential' };

describe('private display state', () => {
  let directory: string;
  let path: string;
  let store: AtomicStore<typeof saved>;
  const create = vi.fn(() => ({ secret: 'new-credential' }));

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vista-private-'));
    path = join(directory, 'vista.json');
    store = new AtomicStore(path, schema);
    create.mockClear();
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it.skipIf(process.platform === 'win32')('restricts legacy permissions on a validated file', async () => {
    await writeFile(path, JSON.stringify(saved));
    await chmod(path, 0o644);
    expect(await store.read(create)).toEqual(saved);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not treat an inaccessible state file as a first run', async () => {
    await writeFile(path, JSON.stringify(saved));
    vi.mocked(lstat).mockRejectedValueOnce(Object.assign(new Error('private diagnostic'), { code: 'EACCES' }));
    await expect(store.read(create)).rejects.toThrow(
      new Error('Saved Vista data is invalid or unsupported. The file was not changed.'),
    );
    expect(create).not.toHaveBeenCalled();
    expect(await readFile(path, 'utf8')).toBe(JSON.stringify(saved));
  });

  it('closes a different file returned by open without reading it or changing its permissions', async () => {
    const other = join(directory, 'other.json');
    await writeFile(path, JSON.stringify(saved));
    await writeFile(other, JSON.stringify({ secret: 'unexpected' }));
    const replacement = await open(other, 'r');
    const read = vi.spyOn(replacement, 'readFile');
    const chmodFile = vi.spyOn(replacement, 'chmod');
    vi.mocked(open).mockResolvedValueOnce(replacement);

    await expect(store.read(create)).rejects.toThrow('Saved Vista data is invalid');
    expect(replacement.fd).toBe(-1);
    expect(read).not.toHaveBeenCalled();
    expect(chmodFile).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(await store.read(create)).toEqual(saved);
  });

  it('never reads or rewrites a multiply linked identity', async () => {
    const other = join(directory, 'other.json');
    await writeFile(other, JSON.stringify(saved));
    await link(other, path);
    await expect(store.read(create)).rejects.toThrow('Saved Vista data is invalid');
    expect(await readFile(other, 'utf8')).toBe(JSON.stringify(saved));
    expect(create).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32').each([true, false])(
    'leaves a symbolic link alone (target exists %s)',
    async (exists) => {
      const other = join(directory, 'other.json');
      if (exists) await writeFile(other, JSON.stringify(saved));
      await symlink(other, path);
      await expect(store.read(create)).rejects.toThrow('Saved Vista data is invalid');
      expect(create).not.toHaveBeenCalled();
      expect(await readlink(path)).toBe(other);
      const content = await readFile(other, 'utf8').catch((error: NodeJS.ErrnoException) => error.code);
      expect(content).toBe(exists ? JSON.stringify(saved) : 'ENOENT');
    },
  );

  it('does not silently replace malformed UTF-8 in a saved credential', async () => {
    const bytes = Buffer.concat([Buffer.from('{"secret":"'), Buffer.from([0xff]), Buffer.from('"}')]);
    await writeFile(path, bytes);
    await expect(store.read(create)).rejects.toThrow('Saved Vista data is invalid');
    expect(await readFile(path)).toEqual(bytes);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not expose a JSON excerpt through the error cause', async () => {
    await writeFile(path, 'private-diagnostic');
    const result = store.read(create);
    await expect(result).rejects.toMatchObject({
      message: expect.stringContaining('file was not changed'),
    });
    await expect(result).rejects.not.toHaveProperty('cause');
    expect(create).not.toHaveBeenCalled();
  });
});
