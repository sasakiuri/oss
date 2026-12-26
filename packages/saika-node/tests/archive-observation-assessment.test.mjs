// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { observationDisposition, verifyArchiveEdition } from '../src/archive-observation-assessment.mjs';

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

test('a new file edition needs its own coordinate capability and four distinct verified quadrants', () => {
  const layout = { coordinateUnit: 'TENTH_MM', axes: 'RIGHT_DOWN' };
  const policy = { ...layout, deviceId: 'Archive', outputRevision: 'B', sourceGeneration: randomUUID() };
  const original = { ...policy, position: [12, -7] };
  const samples = [
    { encoded: [4, -2], expectedMicrometres: [400, 200] },
    { encoded: [-8, -3], expectedMicrometres: [-800, 300] },
    { encoded: [-3, 7], expectedMicrometres: [-300, -700] },
    { encoded: [9, 4], expectedMicrometres: [900, -400] },
  ];
  const fixture = { ...policy, capability: 'ARCHIVED_COORDINATES', samples };
  const check = (testFile, raw = original) => verifyArchiveEdition(policy, raw, testFile);
  assert.deepEqual(check(fixture), [1200, 700]);
  for (const changed of [
    { outputRevision: 'A' },
    { deviceId: 'Unrelated' },
    { sourceGeneration: randomUUID() },
    { coordinateUnit: 'MICROMETRE' },
    { axes: 'RIGHT_UP' },
    { capability: 'NUMERICAL_ONLY' },
    { samples: samples.slice(0, 3) },
    { samples: [...samples.slice(0, 3), samples[0]] },
    { samples: [...samples, { ...samples[0], encoded: [4, 2] }] },
    { samples: [...samples, { encoded: [0, 0], expectedMicrometres: [0, 0] }] },
  ])
    assert.throws(() => check({ ...fixture, ...changed }), /edition|fixture|quadrant/);
  assert.throws(() => check(fixture, { ...original, axes: 'RIGHT_UP' }), /edition/);
  assert.throws(() => check(fixture, { ...original, position: [Number.MAX_SAFE_INTEGER, 3] }), /coordinate/);
});
