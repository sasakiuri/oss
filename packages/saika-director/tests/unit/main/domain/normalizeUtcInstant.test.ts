// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';

import { normalizeUtcInstant } from '@/main/domain/normalizeUtcInstant';

it.each([
  ['2026-09-01T00:00:00Z', 0, '2026-09-01T00:00:00.000Z'],
  ['2026-09-01T00:00:00.100000Z', -101, '2026-08-31T23:59:59.999Z'],
  ['2026-09-01T00:00:00.00012340000Z', -1, '2026-08-31T23:59:59.9991234Z'],
  ['2028-02-29T23:59:59.999000001Z', 1, '2028-03-01T00:00:00.000000001Z'],
  ['0000-01-01T00:00:00Z', -1, null],
  ['9999-12-31T23:59:59.999Z', 1, null],
  ['2026-02-29T00:00:00Z', 0, null],
  ['2026-02-01T00:00:00Z', 0.5, null],
  ['2026-02-01T00:00:00Z', Number.MAX_SAFE_INTEGER, null],
] as const)('shifts %s by %s ms without truncating its fraction', (value, offset, expected) => {
  expect(normalizeUtcInstant(value, offset)).toBe(expected);
});
