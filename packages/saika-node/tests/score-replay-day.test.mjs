// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { checkDayReview } from '../src/records/replay/score-replay-day.mjs';

import { dayWindow, dayReview } from './support/replay-plan.mjs';

function archive() {
  const id = randomUUID;
  const window = dayWindow();
  const paper = {
    workspaceId: id(),
    runId: id(),
    cellId: id(),
    planId: id(),
    sheet: { sourceId: id(), digest: digest(['sheet']), meetId: id() },
    window,
  };
  return { paper, review: dayReview(paper) };
}

test('an archived deferral is tied to its next-day credentials and score source', () => {
  const { paper, review } = archive();
  assert.equal(checkDayReview(paper, review).mode, 'CONTINUE');
  for (const alter of [
    (v) => {
      v.grant.validUntil = '2026-01-01T21:00:00Z';
    },
    (v) => {
      v.grant.postponement.appointmentGeneration = '2';
    },
    (v) => {
      v.grant.postponement.currentManifestDigest = digest(['different']);
    },
    (v) => {
      v.source.sourceId = randomUUID();
    },
    (v) => {
      v.grant.postponement.appointmentCheckedAt = paper.window.interruptedAt;
    },
  ]) {
    const v = structuredClone(review);
    alter(v);
    assert.throws(() => checkDayReview(paper, v), { code: 'REPLAY_DAY_MISMATCH' });
  }
});

test('a day review accepts a precise check inside the final millisecond of intake', () => {
  const { paper, review } = archive();
  const { grant } = review;
  grant.postponement.postponedUntil = '2026-01-01T15:00:00.0001Z';
  grant.postponement.appointmentCheckedAt = '2026-01-03T16:00:00.0001Z';
  grant.plannedEnd = '2026-01-03T16:00:00.0002Z';
  grant.requiredUntil = '2026-01-04T16:00:00.00020Z';
  grant.validUntil = '2026-01-04T16:00:00.0002Z';
  assert.equal(checkDayReview(paper, review).checkedAt, grant.postponement.appointmentCheckedAt);
});

for (const [reason, change] of Object.entries({
  'intake has not reopened': { postponedUntil: '2026-01-02T10:00:00.0001Z' },
  'the mandate has not begun': { validFrom: '2026-01-02T10:00:00.0001Z' },
  'the reserve is missing': { requiredUntil: '2026-01-03T16:00:00Z' },
  'the reserve is just short of 24 hours': { plannedEnd: '2026-01-03T16:00:00.0001Z' },
  'the grant ends within the reserve': {
    requiredUntil: '2026-01-04T16:00:00.0001Z',
    validUntil: '2026-01-04T16:00:00Z',
  },
  'the office check failed': { coversWindow: false },
  'the office reported a problem': { coversWindow: true, issues: ['OFFICE_READ_ONLY'] },
  'the issue list is malformed': { issues: '' },
})) {
  test('a day review refuses resumption when ' + reason, () => {
    const { paper, review } = archive();
    Object.assign('postponedUntil' in change ? review.grant.postponement : review.grant, change);
    assert.throws(() => checkDayReview(paper, review), { code: 'REPLAY_DAY_MISMATCH' });
  });
}
