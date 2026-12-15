import eslintConfig from '@sasakiuri/eslint-config';

export default [
  ...eslintConfig,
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
