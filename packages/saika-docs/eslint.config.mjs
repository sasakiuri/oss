// SPDX-License-Identifier: Apache-2.0
import shared from '@sasakiuri/eslint-config';
import { coreWebVitals } from '@sasakiuri/eslint-config/next';
import testingLibrary from '@sasakiuri/eslint-config/testing-library';
import vitest from '@sasakiuri/eslint-config/vitest';
import storybook from 'eslint-plugin-storybook';

const config = [
  {
    ignores: [
      '.generated/**',
      '.next/**',
      '.wrangler/**',
      'out/**',
      'dist/**',
      'coverage/**',
      'reports/**',
      'storybook-static/**',
      'playwright-report/**',
      'test-results/**',
      '.lighthouseci/**',
      '.lighthouse.reports/**',
      'next-env.d.ts',
      // Type declarations for the plain Node helper scripts.
      'scripts/**/*.d.mts',
    ],
  },
  ...shared,
  vitest,
  { ...testingLibrary, files: ['tests/unit/**/*.test.{ts,tsx}'] },
  ...coreWebVitals,
  ...storybook.configs['flat/recommended'],
  ...[
    ['shared', ['@/app/**', '@/features/**', '@/entities/**']],
    ['entities', ['@/app/**', '@/features/**']],
    ['features', ['@/app/**']],
  ].map(([layer, group]) => ({
    files: [`src/${layer}/**/*.{ts,tsx}`],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group, message: 'Dependencies must follow app → features → entities → shared.' }] },
      ],
    },
  })),
];

export default config;
