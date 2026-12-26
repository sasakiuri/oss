// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { compareFiledReadings } from '../src/archive-reading-comparison.mjs';

const device = { method: 'DEVICE_REPORTED', profileDigest: 'p', unit: 'TENTH_POINTS', value: '101' };
const independent = { ...device, method: 'NATIVE_VERIFIED', value: '100' };

test('the issued source remains designated when a comparison reports a different value', () => {
  const records = [device, independent];
  assert.deepEqual(compareFiledReadings('DEVICE_REPORTED', records), {
    state: 'REPORTED_VALUES_DIFFER',
    designated: [device],
    readings: records,
  });
  assert.deepEqual(compareFiledReadings('NATIVE_VERIFIED', records, independent.profileDigest).designated, [
    independent,
  ]);
  assert.equal(compareFiledReadings('MANUAL_ADJUDICATED', records).state, 'DESIGNATED_READING_MISSING');
});

test('distinct measures and conflicting reports from the designated source require review', () => {
  for (const extra of [{ unit: 'HIT_COUNT' }, { profileDigest: 'other' }]) {
    assert.equal(
      compareFiledReadings('DEVICE_REPORTED', [device, { ...independent, ...extra }]).state,
      'MEASURES_DIFFER',
    );
  }
  assert.equal(
    compareFiledReadings('DEVICE_REPORTED', [device, { ...device, value: '99' }]).state,
    'DESIGNATED_REPORTS_DIFFER',
  );
  assert.equal(compareFiledReadings('DEVICE_REPORTED', [device, device]).state, 'NO_COMPARISON_SOURCE');
  assert.equal(
    compareFiledReadings('DEVICE_REPORTED', [device, { ...independent, value: '101' }]).state,
    'REPORTED_VALUES_AGREE',
  );
});

test('agreeing native and independent readings still require the calculation profile adopted for that ruling', () => {
  const papers = [independent, { ...device, value: independent.value }];
  const adopted = compareFiledReadings('NATIVE_VERIFIED', papers, independent.profileDigest);
  assert.equal(adopted.state, 'REPORTED_VALUES_AGREE');
  const superseded = compareFiledReadings('NATIVE_VERIFIED', papers, 'new-profile');
  assert.equal(superseded.state, 'DESIGNATED_PROFILE_MISMATCH');
  assert.deepEqual(superseded.readings, papers);
});
