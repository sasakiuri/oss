// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { addUtcMilliseconds, elapsedAtLeast, utcClockTick, utcTermState } from '../src/records/cases/utc-instant.mjs';

const instant = (digits) => '2026-12-01T12:00:00.' + digits + 'Z';
const start = Date.parse(instant('000'));

test('time arithmetic stays inside the four-digit UTC years used by the ledger', () => {
  assert.equal(addUtcMilliseconds('0000-01-01T00:00:00.0011Z', -1), '0000-01-01T00:00:00.0001Z');
  assert.equal(addUtcMilliseconds('9999-12-31T23:59:59.9981Z', 1), '9999-12-31T23:59:59.9991Z');
  assert.throws(() => addUtcMilliseconds('0000-01-01T00:00:00Z', -1), /UTC year/);
  assert.throws(() => addUtcMilliseconds('9999-12-31T23:59:59.999Z', 1), /UTC year/);
});

test('terms start and expire at the first whole tick at or after the original instant', () => {
  const term = { validFrom: instant('00100000000'), validUntil: instant('00200000001') };
  assert.equal(utcClockTick(term.validFrom), start + 1);
  assert.equal(utcClockTick(term.validUntil), start + 3);
  assert.equal(utcTermState(term, start), 'SCHEDULED');
  assert.equal(utcTermState(term, start + 1), 'ACTIVE');
  assert.equal(utcTermState(term, start + 2), 'ACTIVE');
  assert.equal(utcTermState(term, start + 3), 'EXPIRED');
});

test('shifting to a different second keeps the exact remainder even with leading and trailing zeros', () => {
  assert.equal(addUtcMilliseconds('2028-03-01T00:00:00.00100000000Z', -2), '2028-02-29T23:59:59.999Z');
  assert.equal(addUtcMilliseconds('2026-12-31T23:59:59.00100000001Z', 999), '2027-01-01T00:00:00.00000000001Z');
  assert.equal(addUtcMilliseconds(instant('00100000000'), -2), '2026-12-01T11:59:59.999Z');
  assert.equal(addUtcMilliseconds(instant('00012340000'), 1001), '2026-12-01T12:00:01.0011234Z');
});

test('elapsed margins and equality use every digit independently of UTC padding', () => {
  assert.equal(elapsedAtLeast(instant('00100000000'), instant('001')), true);
  assert.equal(elapsedAtLeast(instant('001'), instant('0009999999999')), false);
  assert.equal(elapsedAtLeast(instant('00100000001'), instant('00200000001'), 1n), true);
  assert.equal(elapsedAtLeast(instant('00100000001'), instant('00200000000'), 1n), false);
  assert.equal(elapsedAtLeast(instant('002'), instant('00100000000'), -1n), true);
  assert.equal(elapsedAtLeast('invalid', instant('001')), false);
  assert.equal(elapsedAtLeast(null, instant('001')), false);
  assert.equal(elapsedAtLeast(instant('001'), undefined), false);
});
