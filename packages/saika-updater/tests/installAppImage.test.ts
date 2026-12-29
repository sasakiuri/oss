// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { installAppImage, launchAppImage } from '../src/installAppImage';

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, rename: vi.fn(original.rename) };
});

const directories: string[] = [];
const expected = createHash('sha512').update('updated executable').digest('base64');

async function files(currentName = 'Saika.AppImage', nextName = 'Saika-0.4.0.AppImage') {
  const directory = await mkdtemp(join(tmpdir(), 'saika-appimage-test-'));
  directories.push(directory);
  const cache = join(directory, 'cache');
  await mkdir(cache);
  const current = join(directory, currentName);
  const downloaded = join(cache, nextName);
  await writeFile(current, 'previous executable', { mode: 0o755 });
  await writeFile(downloaded, 'updated executable', { mode: 0o755 });
  return { directory, current, downloaded };
}

afterEach(async () => {
  vi.mocked(rename).mockClear();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('AppImage installation', () => {
  it('rejects relative and NUL-containing current paths before installation', async () => {
    const { current, downloaded } = await files();
    const launch = vi.fn();
    for (const path of [basename(current), `${current}\0`]) {
      await expect(installAppImage(path, downloaded, expected, launch)).rejects.toThrow(
        'APPIMAGE must identify an absolute executable path.',
      );
    }
    expect(launch).not.toHaveBeenCalled();
    expect(await readFile(current, 'utf8')).toBe('previous executable');
  });

  it.each(['Saika.AppImage', 'Saika-0.3.0.AppImage'])(
    'keeps %s and removes the staged copy if the cache changed after the download',
    async (name) => {
      const { current, downloaded, directory } = await files(name);
      await writeFile(downloaded, 'different contents');
      const launch = vi.fn();
      await expect(installAppImage(current, downloaded, expected, launch)).rejects.toThrow('checksum');
      expect(launch).not.toHaveBeenCalled();
      expect(await readFile(current, 'utf8')).toBe('previous executable');
      expect((await readdir(directory)).sort()).toEqual([name, 'cache'].sort());
    },
  );

  it('verifies the final partial block of a multi-block image before replacing the current file', async () => {
    const { current, downloaded } = await files();
    const bytes = Buffer.alloc(1024 * 1024 + 1);
    const digest = createHash('sha512').update(bytes).digest('base64');
    const launch = vi.fn();

    bytes[bytes.length - 1] = 1;
    await writeFile(downloaded, bytes);
    await expect(installAppImage(current, downloaded, digest, launch)).rejects.toThrow('checksum');
    expect(launch).not.toHaveBeenCalled();
    expect(await readFile(current, 'utf8')).toBe('previous executable');

    bytes[bytes.length - 1] = 0;
    await writeFile(downloaded, bytes);
    await installAppImage(current, downloaded, digest, launch);
    expect(launch).toHaveBeenCalledOnce();
    expect((await readFile(current)).equals(bytes)).toBe(true);
  });

  it('accepts a matching hexadecimal SHA-512 digest and rejects malformed metadata', async () => {
    const { current, downloaded } = await files();
    const launch = vi.fn();
    await expect(installAppImage(current, downloaded, 'invalid', launch)).rejects.toThrow('checksum');
    expect(launch).not.toHaveBeenCalled();
    await installAppImage(current, downloaded, Buffer.from(expected, 'base64').toString('hex'), launch);
    expect(launch).toHaveBeenCalledOnce();
  });

  it.skipIf(process.platform === 'win32')('refuses symbolic links for both input files', async () => {
    const { directory, current, downloaded } = await files();
    const link = join(directory, 'link.AppImage');
    await symlink(downloaded, link);
    const launch = vi.fn();
    await expect(installAppImage(current, link, expected, launch)).rejects.toThrow('must be files');
    await expect(installAppImage(link, downloaded, expected, launch)).rejects.toThrow('must be files');
    expect(launch).not.toHaveBeenCalled();
    expect(await readFile(current, 'utf8')).toBe('previous executable');
  });

  it('preserves a custom filename and installs the verified contents', async () => {
    const { directory, current, downloaded } = await files();
    const launch = vi.fn(async (destination: string) => {
      expect(await readFile(destination, 'utf8')).toBe('updated executable');
    });

    expect(await installAppImage(current, downloaded, expected, launch)).toBe(current);

    expect(launch).toHaveBeenCalledOnce();
    expect(await readFile(current, 'utf8')).toBe('updated executable');
    expect(await readFile(downloaded, 'utf8')).toBe('updated executable');
    expect(await readdir(directory)).toEqual(expect.arrayContaining(['cache', basename(current)]));
    expect((await readdir(directory)).filter((entry) => entry.startsWith('.saika-update-'))).toHaveLength(0);
  });

  it.skipIf(process.platform === 'win32')('sets executable permissions before launching', async () => {
    const { current, downloaded } = await files();
    await chmod(downloaded, 0o644);
    const launch = vi.fn(async (destination: string) => {
      expect((await stat(destination)).mode & 0o111).toBe(0o111);
    });

    await installAppImage(current, downloaded, expected, launch);

    expect(launch).toHaveBeenCalledOnce();
  });

  it('retains a versioned original until the new process has spawned', async () => {
    const { current, downloaded } = await files('Saika-0.3.0.AppImage');
    let confirmSpawn!: () => void;
    const launch = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          confirmSpawn = resolve;
        }),
    );
    const installation = installAppImage(current, downloaded, expected, launch);
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());

    expect(await readFile(current, 'utf8')).toBe('previous executable');
    confirmSpawn();
    const destination = await installation;

    expect(basename(destination)).toBe('Saika-0.4.0.AppImage');
    expect(await readFile(destination, 'utf8')).toBe('updated executable');
    await expect(stat(current)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['Saika.AppImage', 'Saika-0.3.0.AppImage'])(
    'restores %s after a process launch failure and retains the verified download',
    async (name) => {
      const { directory, current, downloaded } = await files(name);
      const failure = new Error('could not spawn');

      await expect(
        installAppImage(current, downloaded, expected, async () => {
          throw failure;
        }),
      ).rejects.toBe(failure);

      expect(await readFile(current, 'utf8')).toBe('previous executable');
      expect(await readFile(downloaded, 'utf8')).toBe('updated executable');
      expect((await readdir(directory)).sort()).toEqual([name, 'cache'].sort());
    },
  );

  it('keeps a successful launch if the previous version has already been removed', async () => {
    const { directory, current, downloaded } = await files('Saika-0.3.0.AppImage');
    const destination = await installAppImage(current, downloaded, expected, () => rm(current));

    expect(await readFile(destination, 'utf8')).toBe('updated executable');
    expect((await readdir(directory)).sort()).toEqual([basename(downloaded), 'cache'].sort());
  });

  it('identifies the original file when the new version disappears before rollback', async () => {
    const { current, downloaded } = await files('Saika-0.3.0.AppImage');
    const failure = new Error('launch failed');
    await expect(
      installAppImage(current, downloaded, expected, async (destination) => {
        await rm(destination);
        throw failure;
      }),
    ).rejects.toMatchObject({
      message: `AppImage installation and restoration failed. The previous executable is at ${current}.`,
      errors: [failure, expect.objectContaining({ code: 'ENOENT' })],
    });
    expect(await readFile(current, 'utf8')).toBe('previous executable');
  });

  it('leaves the original intact if the atomic replacement fails', async () => {
    const { current, downloaded } = await files();
    vi.mocked(rename).mockRejectedValueOnce(new Error('rename failed'));
    const launch = vi.fn();

    await expect(installAppImage(current, downloaded, expected, launch)).rejects.toThrow('rename failed');

    expect(await readFile(current, 'utf8')).toBe('previous executable');
    expect(launch).not.toHaveBeenCalled();
  });

  it('does not overwrite or remove an existing versioned destination', async () => {
    const { directory, current, downloaded } = await files('Saika-0.3.0.AppImage');
    const destination = join(directory, basename(downloaded));
    await writeFile(destination, 'user file');
    const launch = vi.fn();

    await expect(installAppImage(current, downloaded, expected, launch)).rejects.toMatchObject({ code: 'EEXIST' });

    expect(await readFile(current, 'utf8')).toBe('previous executable');
    expect(await readFile(destination, 'utf8')).toBe('user file');
    expect(launch).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')(
    'detects a real asynchronous spawn error and restores the original executable',
    async () => {
      const { current, downloaded } = await files();
      await writeFile(downloaded, '#!/nonexistent-saika-interpreter\n');

      const checksum = createHash('sha512')
        .update(await readFile(downloaded))
        .digest('base64');
      await expect(installAppImage(current, downloaded, checksum)).rejects.toMatchObject({ code: 'ENOENT' });

      expect(await readFile(current, 'utf8')).toBe('previous executable');
    },
  );

  it.skipIf(process.platform === 'win32')('observes successful process creation', async () => {
    const { downloaded } = await files();
    await writeFile(downloaded, '#!/bin/sh\nexit 0\n');
    await chmod(downloaded, 0o755);

    await expect(launchAppImage(downloaded)).resolves.toBeUndefined();
  });

  it('preserves a recovery copy if the filesystem also rejects restoration', async () => {
    const { directory, current, downloaded } = await files();
    const originalRename = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename)
      .mockImplementationOnce(originalRename.rename)
      .mockRejectedValueOnce(new Error('restoration failed'));

    await expect(
      installAppImage(current, downloaded, expected, async () => {
        throw new Error('spawn failed');
      }),
    ).rejects.toThrow('The previous executable is at');

    const recoveryDirectory = (await readdir(directory)).find((entry) => entry.startsWith('.saika-update-'));
    expect(recoveryDirectory).toBeDefined();
    expect(await readFile(join(directory, recoveryDirectory!, 'previous.AppImage'), 'utf8')).toBe(
      'previous executable',
    );
  });
});
