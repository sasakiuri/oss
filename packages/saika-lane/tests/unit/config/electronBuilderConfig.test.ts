// SPDX-License-Identifier: Apache-2.0
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, matchesGlob, resolve } from 'node:path';

import { vi } from 'vitest';

import manifest from '../../../package.json';

const electron = vi.hoisted(() => vi.fn());
vi.mock('vite-plugin-electron/simple', () => ({ default: electron }));

interface ElectronBuilderConfig {
  files: string[];
  linux?: {
    executableName?: string;
  };
}

describe('electron-builder configuration', () => {
  const config = JSON.parse(
    readFileSync(resolve(__dirname, '../../../electron-builder.json'), 'utf8'),
  ) as ElectronBuilderConfig;

  it('uses a path-safe Linux executable name', () => {
    expect(config.linux?.executableName).toMatch(/^[-A-Za-z0-9_. ]+$/);
  });

  it('restricts the packaged runtime to the application archive and disables external Node controls', () => {
    expect(config).toMatchObject({
      asar: true,
      electronFuses: {
        runAsNode: false,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        onlyLoadAppFromAsar: true,
        enableEmbeddedAsarIntegrityValidation: true,
      },
    });
  });

  it('clears each build directory before writing new output', async () => {
    // The Electron plugin preserves old chunks by default when builds can share a directory.
    const { default: vite } = await import('../../../vite.config');
    expect(electron).toHaveBeenCalledOnce();
    expect(electron.mock.calls[0]?.[0]).toMatchObject({
      main: { vite: { build: { outDir: 'dist/main', emptyOutDir: true } } },
      preload: { vite: { build: { outDir: 'dist/preload', emptyOutDir: true } } },
    });
    expect(vite.build?.outDir).toBe('dist/renderer');
    expect(vite.build?.emptyOutDir).not.toBe(false);
  });

  it('limits packaged build output to the three fresh directories', () => {
    for (const files of [config.files, manifest.files]) {
      expect(files.filter((entry) => entry.startsWith('dist') || entry.startsWith('*'))).toEqual([
        'dist/main/**/*',
        'dist/preload/**/*',
        'dist/renderer/**/*',
      ]);
    }
  });

  const exclusions = config.files.filter((pattern) => pattern.startsWith('!')).map((pattern) => pattern.slice(1));
  const excluded = (file: string) => exclusions.some((pattern) => matchesGlob(file, pattern));

  it('excludes local Saika workspace files from packaged dependencies', () => {
    // Vite bundles the shared Saika code. Electron Builder also walks the linked workspaces.
    const shared = 'node_modules/@sasakiuri/saika-ipc';
    for (const file of ['coverage/index.html', 'tsconfig.tsbuildinfo', 'src/index.ts', 'local-data.json']) {
      expect(excluded(`${shared}/${file}`)).toBe(true);
    }
    expect(excluded(`${shared}/package.json`)).toBe(false);
    expect(excluded(`${shared}/node_modules/zod/index.js`)).toBe(false);
    expect(excluded('node_modules/zod/index.js')).toBe(false);
  });

  it('keeps the SQLite prebuilds without a local build taking precedence', () => {
    const binding = 'node_modules/better-sqlite3';
    const root = dirname(createRequire(import.meta.url).resolve('better-sqlite3/package.json'));
    for (const mode of ['Release', 'Debug']) {
      expect(excluded(`${binding}/build/${mode}/better_sqlite3.node`)).toBe(true);
    }
    for (const file of ['win32-x64.node', 'linux-x64.node', 'linuxmusl-x64.node']) {
      expect(statSync(resolve(root, 'prebuilds', file)).isFile()).toBe(true);
      expect(excluded(`${binding}/prebuilds/${file}`)).toBe(false);
    }
  });

  it('keeps the target serialport prebuilds without a local build taking precedence', () => {
    const binding = 'node_modules/@serialport/bindings-cpp';
    const serialport = createRequire(import.meta.url).resolve('serialport');
    const root = dirname(createRequire(serialport).resolve('@serialport/bindings-cpp/package.json'));
    for (const mode of ['Release', 'Debug']) {
      expect(excluded(`${binding}/build/${mode}/bindings.node`)).toBe(true);
    }
    for (const file of [
      'win32-x64/node.napi.node',
      'linux-x64/node.napi.glibc.node',
      'linux-x64/node.napi.musl.node',
    ]) {
      expect(statSync(resolve(root, 'prebuilds', file)).isFile()).toBe(true);
      expect(excluded(`${binding}/prebuilds/${file}`)).toBe(false);
    }
  });
});
