// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { checkDayReview } from '../src/records/replay/score-replay-day.mjs';

import { dayWindow, dayReview } from './support/replay-plan.mjs';

test('an archived deferral is tied to its next-day credentials and score source', () => {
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
  const review = dayReview(paper);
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
      v.source.sourceId = id();
    },
    (v) => {
      v.grant.postponement.appointmentCheckedAt = window.interruptedAt;
    },
  ]) {
    const v = structuredClone(review);
    alter(v);
    assert.throws(() => checkDayReview(paper, v), { code: 'REPLAY_DAY_MISMATCH' });
  }
});
