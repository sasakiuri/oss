// SPDX-License-Identifier: Apache-2.0
import { createRequire } from 'node:module';

import { expect, it } from 'vitest';

import platform from '../package.json';

const pin = platform.devDependencies.electron;

it('keeps a stable Electron pin at or above the reviewed release with Node.js 24.24.0', () => {
  expect(pin).toMatch(/^[1-9]\d*\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
  const [major = 0, minor = 0, patch = 0] = pin.split('.').map(Number);
  const reviewed = major > 43 || (major === 43 && (minor > 10 || (minor === 10 && patch >= 1)));
  expect(reviewed, `Expected Electron 43.10.1 or later, received ${pin}`).toBe(true);
});

// Electron is a development dependency even when its binary ships with the application.
// Resolve metadata from each workspace without loading Electron or launching a window.
it.each(['director', 'ipc', 'lane', 'platform', 'updater', 'vista'])(
  'saika-%s pins and resolves the same Electron release as the shared platform',
  (workspace) => {
    const load = createRequire(new URL(`../../saika-${workspace}/package.json`, import.meta.url));
    const manifest = load('./package.json') as { devDependencies: { electron: string } };
    const installed = load('electron/package.json') as { version: string };
    expect(manifest.devDependencies.electron).toBe(pin);
    expect(installed.version).toBe(pin);
  },
);
