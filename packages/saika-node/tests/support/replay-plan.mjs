// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';

import { canonicalWireValue as canonical } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { createReplay } from '../../src/records/replay/score-replay-store.mjs';
import { encodedKey } from '../../src/venue-sync/venue-authority-fence.mjs';

/** @param {number[]} revisions @param {number[]} starts */
export function replayPlan(revisions, starts) {
  const workspaceId = randomUUID(),
    venueId = randomUUID(),
    cellId = randomUUID(),
    participantId = randomUUID();
  const shot = { id: randomUUID(), sequence: 1, mode: 'sighting', score: 9, recorded: false };
  const frame = {
    sourceId: randomUUID(),
    subjectId: randomUUID() + ':relay',
    generation: 'a'.repeat(64),
    revision: 1,
    phase: 'MATCH',
    participants: [{ id: participantId, mode: 'match', shots: [shot] }],
  };
  const frames = revisions.map((revision) => ({ ...frame, revision }));
  /** @type {Record<string, any>} */
  const paper = {
    planId: randomUUID(),
    policyId: randomUUID(),
    cellId,
    workspaceId,
    venueId,
    runId: randomUUID(),
    lifecycleEpoch: '0',
    steps: starts.map((first) => ({ stepId: randomUUID(), first })),
    frames: frames.map(digest),
    entries: [{ participantId, observationId: shot.id, allowedMode: 'sighting' }],
  };
  const document = { planId: paper.planId, sourceId: frame.sourceId, entries: paper.entries };
  return { paper, frames, frame: frames[0], participantId, document };
}

export function externalSheet(paper, document) {
  paper.sheet = { sourceId: document.sourceId, digest: digest(document), meetId: randomUUID() };
  delete paper.entries;
}

/** Sign the current paper. Registration stays separate so tests can alter a signed frame or its signature. */
export function signReplay(db, paper, frames) {
  const reviewer = generateKeyPairSync('ed25519');
  /** @param {unknown} value */
  const signed = (value) => sign(null, canonical(value), reviewer.privateKey).toString('base64');
  const plan = { frames, paper, signature: signed(paper) };
  const register = () =>
    createReplay(db, {
      format: 'saika.score-replay.v1',
      workspaceId: paper.workspaceId,
      venueId: paper.venueId,
      reviewerKey: encodedKey(reviewer.publicKey),
      plans: [plan],
    });
  return { signed, plan, register };
}

export function dayWindow() {
  return {
    interruptedAt: '2026-01-01T15:00:00Z',
    decisionId: randomUUID(),
    grantId: randomUUID(),
    appointmentId: randomUUID(),
    appointmentGeneration: '1',
    manifestDigest: digest(['rules']),
    manifestId: randomUUID(),
    principalId: randomUUID(),
  };
}

export function dayReview(paper) {
  const { window } = paper;
  return {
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
}
