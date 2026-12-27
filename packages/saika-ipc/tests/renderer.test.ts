// SPDX-License-Identifier: Apache-2.0
import '../src/renderer';

import { expect, it } from 'vitest';
import { z } from 'zod';

import { queryResponseSchema } from '../src/index';

it('validates renderer responses with dynamic code generation disabled', () => {
  expect(z.config().jitless).toBe(true);
  const response = queryResponseSchema(z.object({ ready: z.boolean() }));
  expect(response.safeParse({ success: true, data: { ready: true } }).success).toBe(true);
  expect(response.safeParse({ success: true, data: { ready: 'true' } }).success).toBe(false);
});
