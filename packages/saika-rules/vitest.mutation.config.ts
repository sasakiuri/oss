// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/ShotResultProjection.test.ts', 'tests/RulePackRegistry.test.ts'],
  },
});
