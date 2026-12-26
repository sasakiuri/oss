// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';

import { issueCertificate } from './certificates.mjs';

export async function verifyExternalRuling({
  dir,
  grant,
  call,
  send,
  saveGrants,
  command,
  approve,
  refs,
  meetingContext,
  originalEditionConfirmedAt,
  originalManifest,
  buildProposal,
  applyAndServe,
}) {
  const { register, registrar, appointment, routingPolicy } = meetingContext;
  const { scope } = appointment;
  const caseId = randomUUID();
  const clerk = { ...grant, permission: 'case-clerk', personId: randomUUID() };
  const former = {
    ...appointment,
    appointmentId: randomUUID(),
    personId: randomUUID(),
    eligibleFunctions: ['IssueDecision'],
  };
  const independent = {
    ...appointment,
    appointmentId: randomUUID(),
    personId: randomUUID(),
    eligibleFunctions: ['VerifyExternalDecision'],
  };
  saveGrants(registrar);
  for (const member of [former, independent])
    await register('RegisterOfficialAppointment', { appointment: member }, member.appointmentId, {
      qualificationEvidenceRefs: refs,
      compatibilityEvidenceRefs: refs,
    });
  const endedAt = new Date().toISOString();
  await register(
    'EndOfficialAppointment',
    {
      appointmentId: former.appointmentId,
      expectedGeneration: former.generation,
      reason: 'The records assignment ended after the paper ruling.',
      effectiveAt: endedAt,
      evidenceRefs: refs,
    },
    former.appointmentId,
  );

  issueCertificate(dir, 'external-reviewer', 'client');
  const token = randomBytes(32).toString('hex');
  const reviewer = {
    ...grant,
    caseIds: [caseId],
    personId: independent.personId,
    principalId: randomUUID(),
    permission: 'procedure-official',
    tokenSha256: createHash('sha256').update(token).digest('hex'),
    certificateFingerprint256: new X509Certificate(readFileSync(join(dir, 'external-reviewer.pem'))).fingerprint256,
  };
  const reviewCall = (method, path, body, headers = {}) =>
    call(method, path, body, { ...headers, authorization: 'Bearer ' + token }, 'external-reviewer');
  const reviewSend = (cmd) =>
    reviewCall('POST', '/commands', JSON.stringify(cmd), { 'content-type': 'application/json' });
  function ok(reply) {
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body;
  }
  async function upload(text, post, request) {
    const bytes = Buffer.from(text);
    const body = {
      uploadId: randomUUID(),
      expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      expectedSize: String(bytes.length),
    };
    ok(await post(command('BeginBlobUpload', { ...body, scope, mediaType: 'text/plain' })));
    ok(
      await request('PUT', '/blob-uploads/' + body.uploadId + '/content', bytes, {
        'content-type': 'application/octet-stream',
        'content-range': `bytes 0-${bytes.length - 1}/${bytes.length}`,
      }),
    );
    ok(await post(command('CompleteBlobUpload', body)));
    return { kind: 'DOCUMENT', digest: body.expectedDigest };
  }
  const act = async (op, payload) => ok(await send({ ...command(op, payload), targetId: caseId })).resultRef.id;
  const read = async (kind, id) => ok(await call('GET', '/resources/' + kind + '/' + id));
  const acceptedText = 'The signed records-office minute directs referral to the meet records office.';
  saveGrants(grant);
  const signed = await upload(acceptedText, send, call);
  const disputed = await upload('A witness recalls a different office and gives no decision time.', send, call);
  saveGrants(clerk);
  const sample = fixtures.find((row) => row.operation === 'RecordCaseReceipt').value.payload;
  await act('RecordCaseReceipt', {
    ...sample,
    caseId,
    caseKind: routingPolicy.decisionKind,
    scope,
    evidenceRefs: refs,
  });
  const time = {
    occurredAt: null,
    recordedAt: new Date().toISOString(),
    uncertaintyMs: null,
    basis: 'DOCUMENT',
    evidenceRefs: [],
  };
  async function file(doc, summary) {
    return act('RecordExternalDecisionEvidence', {
      caseId,
      claimedDeciders: [former.personId],
      claimedDecisionTime: time,
      documentDigest: doc.digest,
      summary,
    });
  }
  const externalRecordId = await file(signed, acceptedText);
  const other = await file(disputed, 'The witness recalls a different destination.');
  const initial = await read('cases', caseId);
  const official = { ...grant, permission: 'procedure-official', personId: appointment.personId, caseIds: [caseId] };
  saveGrants(official);
  await act('RouteCase', {
    caseId,
    expectedCaseRevision: initial.caseRevision,
    policyId: routingPolicy.policyId,
    bodyId: null,
    routeReason: 'Adopted authority for written office proceedings',
    admissibility: 'ADMISSIBLE',
  });
  const routed = await read('cases', caseId);
  const cut = await read(
    'evidence-cuts',
    await act('FreezeCaseRecord', {
      caseId,
      scope,
      expectedCaseRevision: routed.caseRevision,
      evidenceIds: [externalRecordId, other],
      partySubmissionIds: [],
    }),
  );
  const proposal = buildProposal(caseId, routed, cut, routingPolicy, originalManifest);
  proposal.findings = 'The minute names the meet records office. The witness recalls a different destination.';
  proposal.reasoning =
    'The signed minute and the contemporaneous registry establish the destination and deciding officer. The witness could not identify another original.';
  const { proposalDigest: _ignored, ...contents } = proposal;
  proposal.proposalDigest = digest(contents);
  saveGrants({ ...reviewer, permission: 'evidence-submitter' });
  const mandates = await upload(
    'Appointments, adopted edition and office register cover the decision window.',
    reviewSend,
    reviewCall,
  );
  const authenticity = await upload(
    'Office minute compared with its original and attendance. No service receipt found.',
    reviewSend,
    reviewCall,
  );
  saveGrants(reviewer);
  const payload = {
    externalRecordId,
    proposedDecisionId: randomUUID(),
    proposal,
    authorityPolicyId: routingPolicy.policyId,
    historicalAppointmentEvidence: [mandates],
    authenticityEvidence: [authenticity],
  };
  const cmd = { ...command('VerifyExternalDecision', payload), targetId: caseId };
  const pinOf = ({ appointmentId, generation }) => ({ appointmentId, generation });
  const review = {
    sourceRecorderPersonId: clerk.personId,
    verifierAppointment: pinOf(independent),
    policyRevision: routingPolicy.policyRevision,
    decisionFrom: originalEditionConfirmedAt,
    decisionThrough: originalEditionConfirmedAt,
    decidingAppointments: [pinOf(former)],
    consultedAppointments: [],
    applicableRuleEvidenceRefs: [mandates],
    reviewedExternalRecordIds: [externalRecordId, other],
    noticeStatus: 'NOT_DOCUMENTED',
    noticeEvidenceRefs: [],
  };
  const pin = {
    operation: cmd.operation,
    workspaceId: grant.workspaceId,
    meetId: grant.meetId,
    principalId: reviewer.principalId,
    authorityId: independent.appointingAuthorityId,
    payloadDigest: digest(payload),
    validFrom: grant.validFrom,
    validUntil: grant.validUntil,
    verifiedByPersonId: reviewer.personId,
    verificationMethod: 'Compared both accounts, signatures, appointment registry, adopted edition and notice log.',
    evidenceRefs: [authenticity],
    externalDecisionReview: review,
  };
  for (const [change, code] of [
    [{ reviewedExternalRecordIds: [externalRecordId] }, 'EXTERNAL_EVIDENCE_NOT_RECONCILED'],
    [{ decisionThrough: endedAt }, 'HISTORICAL_AUTHORITY_UNCONFIRMED'],
    [{ noticeStatus: 'DOCUMENTED' }, 'EXTERNAL_VERIFICATION_EVIDENCE_REQUIRED'],
  ]) {
    approve({ ...pin, externalDecisionReview: { ...review, ...change } });
    assert.equal((await reviewSend({ ...cmd, commandId: randomUUID() })).body.code, code);
  }
  approve(pin);
  assert.equal((await send(cmd)).status, 403);
  saveGrants(registrar, reviewer);
  assert.equal((await send({ ...cmd, commandId: randomUUID() })).body.code, 'CAPABILITY_UNAVAILABLE');
  saveGrants({ ...grant, permission: 'procedure-official', caseIds: [caseId], personId: randomUUID() }, reviewer);
  assert.equal((await send({ ...cmd, commandId: randomUUID() })).body.code, 'MANDATE_REQUIRED');
  saveGrants(reviewer);
  const verified = ok(await reviewSend(cmd));
  assert.equal(ok(await reviewSend(cmd)).replayed, true);
  const decisionPath = '/resources/decisions/' + verified.resultRef.id;
  const decision = ok(await reviewCall('GET', decisionPath));
  assert.equal(decision.authority.externalVerificationId, cmd.commandId);
  assert.deepEqual(decision.authority.ballotIds, []);
  assert.deepEqual(decision.decidedByPersonIds, [former.personId]);
  assert.deepEqual(decision.issuedAt, time);
  assert.equal(decision.recordedByPersonId, reviewer.personId);
  const auditPath = '/resources/external-verifications/' + cmd.commandId;
  const audit = ok(await reviewCall('GET', auditPath));
  assert.equal(audit.documentDigest, signed.digest);
  assert.equal(audit.reviewingManifestDigest, digest(meetingContext.manifest));
  assert.notEqual(audit.reviewingManifestDigest, decision.proposal.ruleManifestDigest);
  assert.equal(audit.verifiedByPrincipalId, reviewer.principalId);
  assert.deepEqual(audit.review, review);
  saveGrants({ ...reviewer, caseIds: [randomUUID()] });
  assert.equal((await reviewCall('GET', auditPath)).status, 404);
  saveGrants(clerk);
  assert.equal((await call('GET', auditPath)).status, 404);
  assert.equal((await read('ledger-outcomes', externalRecordId)).state, 'UNVERIFIED_EXTERNAL_FACT');
  saveGrants(official);
  const statusBefore = await read('decision-status', decision.decisionId);
  assert.equal(statusBefore.noticeState, 'PENDING');
  assert.equal(statusBefore.effectStatus, 'PENDING');
  await applyAndServe(caseId, decision, routed, official);
  return { reviewer, auditPath, audit, decisionPath, decision };
}
