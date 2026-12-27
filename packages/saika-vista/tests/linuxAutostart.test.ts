// SPDX-License-Identifier: Apache-2.0
import { chmod, lstat, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { linuxAutostartEntry } from '../src/main/linuxAutostart';
import { setLoginStart } from '../src/main/loginStart';

import { cleanUp, temporaryDirectory } from './applicationFixtures';

vi.mock('electron', () => ({ app: { isPackaged: true } }));
afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanUp();
});

it.skipIf(process.platform !== 'linux')('replaces only the named login entry with an owner-only file', async () => {
  const directory = await temporaryDirectory('vista-login-links-');
  vi.stubEnv('XDG_CONFIG_HOME', directory);
  vi.stubEnv('APPIMAGE', '/opt/Vista.AppImage');
  const launcher = join(directory, 'autostart', 'saika-vista.desktop');
  const other = join(directory, 'other');
  await mkdir(join(directory, 'autostart'));
  await writeFile(other, 'previous');
  await symlink(other, launcher);
  await setLoginStart(true);
  expect(await readFile(other, 'utf8')).toBe('previous');
  expect((await lstat(launcher)).isFile()).toBe(true);
  await chmod(launcher, 0o644);
  await setLoginStart(true);
  expect((await lstat(launcher)).mode & 0o777).toBe(0o600);
  expect(await readFile(launcher, 'utf8')).toBe(linuxAutostartEntry('/opt/Vista.AppImage'));
});

describe('Linux login startup entry', () => {
  const launcher = String.raw`Exec="/bin/sh" "-c" "exec \\"\\$1\\"" "saika-vista"`;

  it('passes the AppImage path separately from the fixed launcher script', () => {
    expect(linuxAutostartEntry('/home/operator/Saika Vista.AppImage')).toBe(
      `[Desktop Entry]\nType=Application\nName=Saika Vista\n${launcher} "/home/operator/Saika Vista.AppImage"\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`,
    );
  });

  it.each([
    ['/opt/Vista$demo.AppImage', String.raw`/opt/Vista\\$demo.AppImage`],
    ['/opt/Vista`demo.AppImage', '/opt/Vista\\\\`demo.AppImage'],
    ['/opt/Vista"demo.AppImage', String.raw`/opt/Vista\\"demo.AppImage`],
    ['/opt/Vista\\demo.AppImage', String.raw`/opt/Vista\\\\demo.AppImage`],
    ['/opt/Vista%f-%U-100%.AppImage', '/opt/Vista%%f-%%U-100%%.AppImage'],
    ['/opt/Vista=demo.AppImage', '/opt/Vista=demo.AppImage'],
    ['/opt/Vista$(printf injected);demo.AppImage', String.raw`/opt/Vista\\$(printf injected);demo.AppImage`],
  ])('preserves literal characters in %s through both Desktop Entry escape layers', (path, encoded) => {
    expect(linuxAutostartEntry(path).split('\n')).toContain(`${launcher} "${encoded}"`);
  });

  it.each(['/opt/Vista\nExec=other.AppImage', '/opt/Vista\rHidden=true.AppImage'])(
    'rejects line breaks before a startup file can be written: %j',
    (path) => {
      expect(() => linuxAutostartEntry(path)).toThrow('not supported');
    },
  );

  it.each(['', 'Vista.AppImage', '-a', '/opt/Vista\0.AppImage', '/opt/Vista\t.AppImage'])(
    'refuses ambiguous executable paths %j',
    (path) => {
      expect(() => linuxAutostartEntry(path)).toThrow('not supported');
    },
  );
});
