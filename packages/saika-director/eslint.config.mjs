import eslintConfig from '@sasakiuri/eslint-config';
import {
  preloadRestrictedImports,
  rendererRestrictedImports,
  restrictImports,
} from '@sasakiuri/eslint-config/electron';
import testingLibrary from '@sasakiuri/eslint-config/testing-library';
import vitest from '@sasakiuri/eslint-config/vitest';

// The IPC main helpers load Electron's app module, so only main-process code may import them.
const ipcMainHelpers = {
  name: '@sasakiuri/saika-ipc/main',
  message: 'Only main-process code may import the IPC main helpers.',
};

const moduleBarrels = {
  group: ['@/main/modules/*/*', '@/main/modules/*/**'],
  message: 'Import from module barrel export instead (e.g., @/main/modules/championship).',
};

const moduleInternals = {
  group: ['@/main/modules/*/*', '@/main/modules/*/**'],
  message:
    'Import from module barrel export instead (e.g., @/main/modules/championship). Internal module files should not be accessed directly from outside the module.',
};

const infraComposers = ['src/main/composition/**/*.ts', 'src/main/main.ts'];
const moduleCatalog = ['src/main/composition/modules.ts'];
const featureCore = ['src/main/modules/*/application/**/*.ts', 'src/main/modules/*/domain/**/*.ts'];
const storageMessage = 'Feature application and domain code reaches files and databases through ports in infra/.';
const storageModules = ['better-sqlite3', 'fs', 'node:fs', 'fs/promises', 'node:fs/promises'].map((name) => ({
  name,
  message: storageMessage,
}));
const rendererFromMain = {
  group: ['@/renderer/*', '@/renderer/**'],
  message: 'Main process must not import from renderer.',
};

export default [
  ...eslintConfig,
  vitest,
  { ...testingLibrary, files: ['tests/unit/renderer/**/*.test.{ts,tsx}'] },

  {
    files: ['**/*.{js,mjs,ts,tsx}'],
    rules: {
      'import/order': 'off',
      'import/no-duplicates': 'off',
      'import/newline-after-import': 'off',
    },
  },

  // Renderer access to main-process services goes through IPC.
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': restrictImports(rendererRestrictedImports, {
        paths: [ipcMainHelpers],
        patterns: [
          {
            group: ['@/main/*', '@/main/**'],
            message: 'Renderer must not import from main process. Use @/shared/ or IPC contracts instead.',
          },
        ],
      }),
    },
  },

  // Main-process modules use public module exports and cannot import renderer code. Module barrels export no
  // infra/ adapters: the composition root and the startup entry import those by path. Feature application and
  // domain code also leaves files and SQLite to infra/ adapters.
  {
    files: ['src/main/**/*.{ts,tsx}'],
    ignores: [...infraComposers],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [rendererFromMain, moduleInternals],
        },
      ],
    },
  },
  {
    files: featureCore,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: storageModules,
          patterns: [rendererFromMain, moduleInternals],
        },
      ],
    },
  },
  {
    files: infraComposers,
    ignores: moduleCatalog,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            rendererFromMain,
            {
              regex: '^@/main/modules/[^/]+/(?!infra/)',
              message:
                'Import from module barrel export instead (e.g., @/main/modules/championship); only infra/ adapters are imported by path.',
            },
          ],
        },
      ],
    },
  },

  // The static catalog assembles registrations. Other composition code uses feature exports and infra adapters.
  {
    files: moduleCatalog,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            rendererFromMain,
            {
              regex: '^@/main/modules/[^/]+/(?![^/]+\\.module$)',
              message: 'The module catalog imports only feature entry points and their registration files.',
            },
          ],
        },
      ],
    },
  },

  // Shared code and preload use public module exports; the sandboxed preload cannot load Node.js or main-process
  // modules.
  {
    files: ['src/shared/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': restrictImports(rendererRestrictedImports, { patterns: [moduleBarrels] }),
    },
  },
  {
    files: ['src/preload/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictImports(preloadRestrictedImports, {
        paths: [ipcMainHelpers],
        patterns: [moduleBarrels],
      }),
    },
  },
];
