// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { fixedFilingTime } from '../src/records/cases/utc-instant.mjs';

test('assess the central filing instant against the adopted boundary at the recorded precision', () => {
  const at = '2026-05-03T12:15:00.120Z';
  const before = '2026-05-03T12:15:00.119999999Z';
  const after = '2026-05-03T12:15:00.120000001Z';
  const policy = { trigger: 'FIXED_TIME', fixedAt: '2026-05-03 12:15:00.120000Z', boundary: 'EXCLUSIVE' };
  assert.equal(fixedFilingTime(before, policy), 'TIMELY');
  assert.equal(fixedFilingTime(at, policy), 'LATE');
  assert.equal(fixedFilingTime(at, { ...policy, boundary: 'INCLUSIVE' }), 'TIMELY');
  assert.equal(fixedFilingTime(after, { ...policy, boundary: 'INCLUSIVE' }), 'LATE');
  assert.equal(fixedFilingTime(at, { ...policy, boundary: 'OFFICIAL_REVIEW' }), 'REVIEW_REQUIRED');
  assert.equal(fixedFilingTime(at, { trigger: 'DECISION_ANNOUNCEMENT' }), 'REVIEW_REQUIRED');
});
