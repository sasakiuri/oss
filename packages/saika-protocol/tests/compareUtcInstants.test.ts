// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';

import { compareUtcInstants } from '../src/compareUtcInstants';
import { utcMilliseconds } from '../src/v3/source-time';

const second = '2026-09-04T00:00:01';
it.each([
  ['Z', 0],
  ['.1Z', 100],
  ['.01Z', 10],
  ['.001Z', 1],
  ['.0009Z', 0],
  ['.00012340000Z', 0],
  ['.0100000000000Z', 10],
] as const)('truncates the UTC fraction %s at the millisecond boundary', (suffix, millis) => {
  expect(utcMilliseconds(second + suffix)).toBe(Date.parse(second + 'Z') + millis);
});

it.each([
  ['.00012340000Z', '.0001234Z', 0],
  ['.0100000000000Z', '.01Z', 0],
  ['.001001000000Z', '.002Z', -1],
  ['.000100000000Z', '.00009999999Z', 1],
  ['.1Z', '.0999999999999999999999999999Z', 1],
  ['.00000000000000000001Z', 'Z', 1],
  ['.1234567800001Z', '.1234567800000Z', 1],
  ['.000Z', 'Z', 0],
] as const)('compares %s and %s without shifting significant digits', (a, b, expected) => {
  const forward = compareUtcInstants(second + a, second + b);
  const reverse = compareUtcInstants(second + b, second + a);
  expect(Math.sign(forward)).toBe(expected);
  expect(Math.sign(reverse)).toBe(expected === 0 ? 0 : -expected);
});

it('keeps calendar differences ahead of fractional seconds', () => {
  expect(compareUtcInstants('2027-01-01T00:00:00Z', '2026-12-31T23:59:59.999999999999Z')).toBeGreaterThan(0);
});
