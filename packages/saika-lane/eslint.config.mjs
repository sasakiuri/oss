// SPDX-License-Identifier: Apache-2.0
import eslintConfig from '@sasakiuri/eslint-config';
import {
  preloadRestrictedImports,
  rendererRestrictedImports,
  restrictImports,
} from '@sasakiuri/eslint-config/electron';
import testingLibrary from '@sasakiuri/eslint-config/testing-library';
import vitest from '@sasakiuri/eslint-config/vitest';

export default [
  ...eslintConfig,
  vitest,
  { ...testingLibrary, files: ['tests/unit/renderer/**/*.test.{ts,tsx}'] },
  // The IPC main helpers load Electron's app module, so only main-process code may import them.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/main/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@sasakiuri/saika-ipc/main',
              message: 'Only main-process code may import the IPC main helpers.',
            },
          ],
        },
      ],
    },
  },
  // Renderers and the sandboxed preload script cannot load Node.js or main-process modules.
  {
    files: ['src/{renderer,shared}/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': restrictImports(rendererRestrictedImports) },
  },
  { files: ['src/preload/**/*.ts'], rules: { 'no-restricted-imports': restrictImports(preloadRestrictedImports) } },
];
