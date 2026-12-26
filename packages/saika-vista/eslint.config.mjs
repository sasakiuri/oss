// SPDX-License-Identifier: Apache-2.0
import config from '@sasakiuri/eslint-config';
import {
  preloadRestrictedImports,
  rendererRestrictedImports,
  restrictImports,
} from '@sasakiuri/eslint-config/electron';
import testingLibrary from '@sasakiuri/eslint-config/testing-library';
import vitest from '@sasakiuri/eslint-config/vitest';

export default [
  { ignores: ['playwright-report/**', 'test-results/**'] },
  ...config,
  vitest,
  { ...testingLibrary, files: ['tests/renderer/**/*.test.{ts,tsx}'] },
  {
    files: ['src/{renderer,shared}/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': restrictImports(rendererRestrictedImports, {
        patterns: [{ group: ['**/main/**'], message: 'Renderers reach the main process through IPC.' }],
      }),
    },
  },
  { files: ['src/preload/**/*.ts'], rules: { 'no-restricted-imports': restrictImports(preloadRestrictedImports) } },
];
