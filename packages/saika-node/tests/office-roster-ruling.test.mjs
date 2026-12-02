// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { rosterFilingTime } from '../src/office-roster-ruling.mjs';

test('assess the central filing instant against the adopted boundary at the recorded precision', () => {
  const at = '2026-05-03T12:15:00.120Z';
  const before = '2026-05-03T12:15:00.119999999Z';
  const after = '2026-05-03T12:15:00.120000001Z';
  const policy = { trigger: 'FIXED_TIME', fixedAt: '2026-05-03 12:15:00.120000Z', boundary: 'EXCLUSIVE' };
  assert.equal(rosterFilingTime(before, policy), 'TIMELY');
  assert.equal(rosterFilingTime(at, policy), 'LATE');
  assert.equal(rosterFilingTime(at, { ...policy, boundary: 'INCLUSIVE' }), 'TIMELY');
  assert.equal(rosterFilingTime(after, { ...policy, boundary: 'INCLUSIVE' }), 'LATE');
  assert.equal(rosterFilingTime(at, { ...policy, boundary: 'OFFICIAL_REVIEW' }), 'REVIEW_REQUIRED');
  assert.equal(rosterFilingTime(at, { trigger: 'DECISION_ANNOUNCEMENT' }), 'REVIEW_REQUIRED');
});
