// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { checkDayReview } from '../src/records/replay/score-replay-day.mjs';

test('an archived deferral is tied to its next-day credentials and score source', () => {
  const id = randomUUID;
  const window = {
    interruptedAt: '2026-01-01T15:00:00Z',
    decisionId: id(),
    grantId: id(),
    appointmentId: id(),
    appointmentGeneration: '1',
    manifestDigest: digest(['rules']),
    manifestId: id(),
    principalId: id(),
  };
  const paper = {
    workspaceId: id(),
    runId: id(),
    cellId: id(),
    planId: id(),
    sheet: { sourceId: id(), digest: digest(['sheet']), meetId: id() },
    window,
  };
  const review = {
    mode: 'CONTINUE',
    oldRunId: paper.runId,
    planId: paper.planId,
    source: paper.sheet,
    manifestId: window.manifestId,
    grant: {
      workspaceId: paper.workspaceId,
      meetId: paper.sheet.meetId,
      grantId: window.grantId,
      state: 'ACTIVE',
      principalId: window.principalId,
      permission: 'schedule-organizer',
      validFrom: '2026-01-01T00:00:00Z',
      validUntil: '2026-01-06T00:00:00Z',
      requiredUntil: '2026-01-04T16:00:00Z',
      plannedEnd: '2026-01-03T16:00:00Z',
      postponement: {
        decisionId: window.decisionId,
        appointmentId: window.appointmentId,
        appointmentGeneration: '1',
        appointmentCheckedAt: '2026-01-02T10:00:00Z',
        postponedUntil: '2026-01-02T09:00:00Z',
        issuedManifestDigest: window.manifestDigest,
        currentManifestDigest: window.manifestDigest,
        revisedTimetableDigest: digest(['day2']),
        suppliedDigest: digest(['day2']),
      },
    },
  };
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
