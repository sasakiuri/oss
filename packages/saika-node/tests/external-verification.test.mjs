// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';

import { fixtureTime, setup } from './support/deliberation.mjs';

test('an independent officer verifies the original paper ruling and its historical mandates without creating ballots', (t) => {
  const f = setup(t);
  const [one, two, verifier] = f.officials;
  const { policy, scope, caseId, workspace } = f;
  const reviewer = f.appointments[2];
  f.register({ ...reviewer, generation: '1', eligibleFunctions: ['VerifyExternalDecision'] });
  const when = '2026-11-25T14:00:00.000456Z';
  const bytes = Buffer.from(
    'Synthetic signed office minutes: the two members referred this file to the review office.',
  );
  const doc = {
    uploadId: randomUUID(),
    expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    expectedSize: String(bytes.length),
    mediaType: 'text/plain',
    scope,
  };
  f.blobs.begin(workspace, f.clerk.principalId, doc, '2027-01-01T00:00:00Z');
  f.blobs.put(workspace, f.clerk.principalId, doc.uploadId, 0, bytes.length, bytes);
  f.blobs.complete(workspace, f.clerk.principalId, doc);
  const source = {
    caseId,
    claimedDeciders: [one.personId, two.personId],
    documentDigest: doc.expectedDigest,
    claimedDecisionTime: {
      occurredAt: when,
      recordedAt: new Date(fixtureTime).toISOString(),
      basis: 'DOCUMENT',
      uncertaintyMs: '1',
      evidenceRefs: [],
    },
    summary: bytes.toString(),
  };
  const clerk = { ...f.clerk, personId: randomUUID() };
  const sourceCommand = { operation: 'RecordExternalDecisionEvidence', payload: source, commandId: randomUUID() };
  f.route();
  const entry = f.entries.append(workspace, clerk, sourceCommand, Buffer.from(JSON.stringify(sourceCommand)));
  const snapshot = f.entries.getCase(workspace, clerk, caseId);
  const cut = f.get(
    f.apply('FreezeCaseRecord', {
      scope,
      caseId,
      expectedCaseRevision: snapshot.caseRevision,
      evidenceIds: [entry.id],
      partySubmissionIds: [],
    }),
  );
  const proposal = f.proposal(cut);
  const payload = {
    externalRecordId: entry.id,
    proposedDecisionId: randomUUID(),
    proposal,
    authorityPolicyId: policy.policyId,
    historicalAppointmentEvidence: [f.evidence],
    authenticityEvidence: [f.evidence],
  };
  const first = {
    ...f.appointments[0],
    generation: '1',
    validFrom: '2026-11-25T13:59:59.999456Z',
    validUntil: '2026-11-25T14:00:00.0014561Z',
  };
  f.register(first);
  const review = {
    sourceRecorderPersonId: clerk.personId,
    verifierAppointment: { appointmentId: reviewer.appointmentId, generation: '1' },
    policyRevision: policy.policyRevision,
    decisionFrom: '2026-11-25T13:59:59.9994560Z',
    decisionThrough: '2026-11-25T14:00:00.001456Z',
    decidingAppointments: [first, f.appointments[1]].map(({ appointmentId, generation }) => ({
      appointmentId,
      generation,
    })),
    applicableRuleEvidenceRefs: [f.evidence],
    consultedAppointments: [],
    reviewedExternalRecordIds: [entry.id],
    noticeStatus: 'NOT_DOCUMENTED',
    noticeEvidenceRefs: [],
  };
  const pin = {
    operation: 'VerifyExternalDecision',
    workspaceId: workspace,
    meetId: scope.meetId,
    principalId: verifier.principalId,
    verifiedByPersonId: verifier.personId,
    authorityId: reviewer.appointingAuthorityId,
    payloadDigest: digest(payload),
    validFrom: '2026-11-01T00:00:00Z',
    validUntil: '2027-01-01T00:00:00Z',
    verificationMethod: 'Checked signed attendance, majority decision, authority, scope and notice register.',
    evidenceRefs: [f.evidence],
    externalDecisionReview: review,
  };
  const verify = (p = pin, body = payload, actor = verifier) =>
    f.apply('VerifyExternalDecision', body, { ...actor, authorityApprovals: [p] });
  assert.throws(() => verify({ ...pin, payloadDigest: digest({}) }), { code: 'LOCAL_APPROVAL_REQUIRED' });
  assert.throws(
    () => verify({ ...pin, externalDecisionReview: { ...review, sourceRecorderPersonId: verifier.personId } }),
    { code: 'EXTERNAL_VERIFIER_NOT_INDEPENDENT' },
  );
  assert.throws(
    () =>
      verify({
        ...pin,
        externalDecisionReview: { ...review, decidingAppointments: review.decidingAppointments.slice(0, 1) },
      }),
    { code: 'HISTORICAL_AUTHORITY_UNCONFIRMED' },
  );
  assert.throws(
    () => verify({ ...pin, externalDecisionReview: { ...review, reviewedExternalRecordIds: [randomUUID()] } }),
    { code: 'EXTERNAL_EVIDENCE_NOT_RECONCILED' },
  );
  assert.throws(() => verify({ ...pin, externalDecisionReview: { ...review, decisionFrom: '2025-01-01T00:00:00Z' } }), {
    code: 'HISTORICAL_AUTHORITY_UNCONFIRMED',
  });
  assert.throws(() => verify({ ...pin, externalDecisionReview: { ...review, policyRevision: '999' } }));
  const self = { ...verifier, principalId: clerk.principalId };
  assert.throws(() => verify({ ...pin, principalId: self.principalId }, payload, self), {
    code: 'EXTERNAL_VERIFIER_NOT_INDEPENDENT',
  });
  const absent = {
    ...payload,
    authenticityEvidence: [{ ...f.evidence, digest: digest('missing supporting original') }],
  };
  assert.throws(() => verify({ ...pin, payloadDigest: digest(absent) }, absent), { code: 'NOT_FOUND' });
  assert.throws(
    () =>
      verify({
        ...pin,
        externalDecisionReview: {
          ...review,
          decisionFrom: '2026-11-26T00:00:00Z',
          decisionThrough: '2026-11-26T00:00:00Z',
        },
      }),
    { code: 'HISTORICAL_TIME_UNCONFIRMED' },
  );
  // The entire uncertainty interval must fit, even across a second boundary.
  for (const change of [
    { decisionFrom: '2026-11-25T13:59:59.9994561Z' },
    { decisionThrough: '2026-11-25T14:00:00.0014559Z' },
    { decisionThrough: '2026-12-01T00:00:00.0000001Z' },
  ]) {
    assert.throws(() => verify({ ...pin, externalDecisionReview: { ...review, ...change } }), {
      code: 'HISTORICAL_TIME_UNCONFIRMED',
    });
  }
  for (const change of [{ decisionFrom: '2026-11-25T13:59:59.9994559Z' }, { decisionThrough: first.validUntil }]) {
    assert.throws(() => verify({ ...pin, externalDecisionReview: { ...review, ...change } }), {
      code: 'HISTORICAL_AUTHORITY_UNCONFIRMED',
    });
  }
  assert.equal(f.entries.getCase(workspace, clerk, caseId).decisionHeadId, null);
  const result = verify();
  assert.equal(result.id, payload.proposedDecisionId);
  const decision = f.store.get(workspace, verifier, 'decisions', result.id);
  assert.deepEqual(decision.decidedByPersonIds, source.claimedDeciders);
  assert.equal(decision.recordedByPersonId, verifier.personId);
  assert.deepEqual(decision.issuedAt, source.claimedDecisionTime);
  assert.equal(decision.recordOrigin, 'VERIFIED_EXTERNAL_FACT');
  assert.equal(decision.authority.panelSnapshotId, null);
  assert.equal(decision.authority.castingVoteId, null);
  assert.ok(!Object.hasOwn(decision.authority, 'ballotCutId'));
  assert.deepEqual(decision.authority.ballotIds, []);
  const audit = f.store.get(workspace, verifier, 'external-verifications', decision.authority.externalVerificationId);
  assert.equal(audit.externalRecordId, entry.id);
  assert.equal(audit.documentDigest, doc.expectedDigest);
  assert.equal(audit.review.sourceRecorderPersonId, clerk.personId);
  assert.equal(audit.verifiedByPersonId, verifier.personId);
  const readAudit = (actor) => f.store.get(workspace, actor, 'external-verifications', audit.verificationId);
  assert.deepEqual(readAudit(two), audit);
  assert.throws(() => readAudit({ ...verifier, principalId: randomUUID() }), {
    code: 'MANDATE_REQUIRED',
    status: 403,
  });
  f.register({ ...f.appointments[0], generation: '2', role: 'CLERK', eligibleFunctions: ['RecordDecisionNotice'] });
  assert.deepEqual(f.store.get(workspace, one, 'decisions', result.id), decision);
  assert.throws(() => readAudit(one), { code: 'MANDATE_REQUIRED', status: 403 });
  assert.equal(f.store.get(workspace, verifier, 'decision-status', result.id).effectStatus, 'PENDING');
  assert.equal(f.entries.get(workspace, clerk, entry.id).state, 'UNVERIFIED_EXTERNAL_FACT');
});
