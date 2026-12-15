import eslintConfig from '@sasakiuri/eslint-config';
import globals from 'globals';

export default [
  ...eslintConfig,
  {
    // Most of these files are not type-checked, so ESLint is what reports a misspelled or missing identifier.
    files: ['**/*.mjs'],
    ignores: ['src/book-status-reader.mjs'],
    languageOptions: { globals: globals.nodeBuiltin },
    rules: { 'no-undef': 'error' },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { globals: globals.node },
    rules: { 'no-undef': 'error' },
  },
  {
    // Served to the browser by the Results Book status display.
    files: ['src/book-status-reader.mjs'],
    languageOptions: { globals: globals.browser },
    rules: { 'no-undef': 'error' },
  },
  {
    // Self-hashed sources: their bytes are stored digests (see README, "Self-hashed source files").
    ignores: [
      'src/qualification-standings.mjs',
      'src/preliminary-standings.mjs',
      'src/venue-bulletin.mjs',
      'src/archived-result-inputs.mjs',
      'src/archive-map-worker.mjs',
      'src/archive-scope-review.mjs',
      'src/archive-observation-assessment.mjs',
    ],
  },
];
