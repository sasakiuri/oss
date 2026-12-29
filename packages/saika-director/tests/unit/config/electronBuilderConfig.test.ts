// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';

import config from '../../../electron-builder.json';
import manifest from '../../../package.json';

const electron = vi.hoisted(() => vi.fn());
vi.mock('vite-plugin-electron/simple', () => ({ default: electron }));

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
