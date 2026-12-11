// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { observationDisposition } from '../src/archive-observation-assessment.mjs';

const clock = { clockModelId: randomUUID(), clockEpoch: randomUUID() };
const fixedAt = '2026-10-01T00:00:00.000001Z';
const deadline = (boundary) => ({ observationDeadline: { ...clock, fixedAt, boundary } });
const observation = (occurredAt, uncertaintyMs) => ({ ...clock, occurredAt, uncertaintyMs });

test('both ends of the signed interval use the adopted precision and inclusion rule across midnight', () => {
  const inclusive = deadline('INCLUSIVE');
  const exclusive = deadline('EXCLUSIVE');
  for (const [at, uncertainty, included, excluded] of [
    ['2026-09-30T23:59:59.999001Z', '1', 'ACCEPTED', 'HELD'],
    ['2026-10-01T00:00:00.001001Z', '1', 'HELD', 'EXCLUDED'],
    ['2026-10-01T00:00:00.000001000Z', '0', 'ACCEPTED', 'EXCLUDED'],
    ['2026-10-01T00:00:00.000001001Z', '0', 'EXCLUDED', 'EXCLUDED'],
    ['2026-10-01T00:00:00Z', '0', 'ACCEPTED', 'ACCEPTED'],
  ]) {
    assert.equal(observationDisposition(inclusive, observation(at, uncertainty)), included);
    assert.equal(observationDisposition(exclusive, observation(at, uncertainty)), excluded);
  }
});

test('unknown or unrelated timing evidence cannot produce a score under a deadline', () => {
  const valid = observation(fixedAt, '0');
  for (const time of [
    undefined,
    { ...valid, clockEpoch: randomUUID() },
    { ...valid, clockModelId: randomUUID() },
    { ...valid, uncertaintyMs: null },
    { ...valid, uncertaintyMs: '-1' },
    { ...valid, occurredAt: 'unknown' },
    { ...valid, uncertaintyMs: '9223372036854775807' },
  ])
    assert.equal(observationDisposition(deadline('INCLUSIVE'), time), 'HELD');
  assert.equal(observationDisposition(deadline('OFFICIAL_REVIEW'), valid), 'HELD');
  assert.equal(observationDisposition({}, undefined), 'ACCEPTED');
  assert.throws(() => observationDisposition({ observationDeadline: null }, valid), /adopted boundary/);
  assert.throws(() => observationDisposition(deadline('UNKNOWN'), valid), /adopted boundary/);
});
