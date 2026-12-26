// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';

import { appealFeeBundle, example, reviseEdition, seal } from './procedure-fixtures.mjs';

export function officeCommands({ send, call, command }) {
  const acted = async (c) => {
    const reply = await send(c);
    assert.equal(reply.status, 200, c.operation + ' ' + JSON.stringify(reply.body));
    return reply.body.resultRef;
  };
  const read = async (ref) => {
    const reply = await call('GET', '/resources/' + ref.kind + '/' + ref.id);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body;
  };
  const desk = async (id) => {
    const reply = await call('GET', '/resources/cases/' + id + '?deskActions=1');
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body;
  };
  const actOn = (targetId) => (op, payload) => acted({ ...command(op, payload), targetId });
  return { acted, read, desk, actOn };
}

/** Draft under the chosen edition, apply the decision, and serve the recipient. */
export function officeDecisions(
  { send, call, command, grant, saveGrants, config },
  { appointment, manifest },
  { acted, read, actOn },
  onDispatched = undefined,
) {
  const { nodeId, ownerEpoch } = config;
  const { scope } = appointment;
  const doc = manifest.documents[0];
  const unappointedPerson = randomUUID();
  function buildProposal(caseId, routed, cut, policy, edition) {
    const { proposal } = example('DraftDecision');
    const target = {
      targetId: caseId,
      targetKind: 'PROCEDURE',
      ownerNodeId: nodeId,
      ownerEpoch,
      expectedRevision: routed.caseRevision,
    };
    Object.assign(proposal, {
      proposalId: randomUUID(),
      caseId,
      expectedCaseRevision: routed.caseRevision,
      procedurePolicyId: policy.policyId,
      ruleManifestDigest: digest(edition),
      factsDigest: routed.caseDigest,
      evidenceCutId: cut.cutId,
      evidenceCutDigest: cut.cutDigest,
      ruleRefs: [doc],
      scope,
      affectedTargets: [target],
      effects: [
        {
          effectId: randomUUID(),
          kind: 'REFERRAL_ONLY',
          target,
          payload: { externalAuthorityName: 'Meet records office', referralId: randomUUID() },
        },
      ],
      noticePolicyId: policy.noticePolicyId,
      appealPolicyId: policy.appealPolicyId,
    });
    return proposal;
  }
  async function draft(caseId, routed, cut, policy, manualOutcome, edition = manifest) {
    const proposal = buildProposal(caseId, routed, cut, policy, edition);
    const [target] = proposal.affectedTargets;
    if (manualOutcome)
      proposal.effects = [{ effectId: randomUUID(), target, kind: 'MANUAL_OUTCOME_ONLY', payload: manualOutcome }];
    seal(proposal, 'proposalDigest');
    await actOn(caseId)('DraftDecision', { proposal });
    return proposal;
  }
  async function applyAndServe(caseId, decision, routed, assignee, servingAppointment = appointment) {
    const act = actOn(caseId);
    const proposal = decision.proposal;
    const target = proposal.affectedTargets[0];
    const receipt = {
      decisionId: decision.decisionId,
      decisionRevision: decision.decisionRevision,
      proposalDigest: proposal.proposalDigest,
      targetSetDigest: digest(proposal.affectedTargets),
      effectId: proposal.effects[0].effectId,
      targetId: caseId,
      ownerNodeId: nodeId,
      ownerEpoch,
      applicationRevision: '1',
      resultingRevision: String(BigInt(target.expectedRevision) + 2n),
      status: 'APPLIED',
      evidenceRefs: [],
    };
    const recordReferral = { ...command('RecordDecisionApplication', { receipt }), targetId: caseId };
    assert.equal((await send(recordReferral)).status, 503);
    const finality = proposal.effects[0].kind === 'SET_ADMISSIBILITY';
    if (finality) {
      saveGrants({ ...assignee, referralOwner: { nodeId, epoch: ownerEpoch } });
      assert.equal((await send(recordReferral)).body.code, 'TARGET_OWNER_MANDATE_REQUIRED');
      assert.equal((await read({ kind: 'cases', id: caseId })).admissibility, 'UNDECIDED');
    }
    const ownerGrant = {
      ...assignee,
      [finality ? 'admissibilityOwner' : 'referralOwner']: { nodeId, epoch: ownerEpoch },
    };
    saveGrants({ ...ownerGrant, personId: unappointedPerson });
    const deniedApplication = await send({ ...recordReferral, commandId: randomUUID() });
    assert.equal(deniedApplication.status, 403);
    assert.equal(deniedApplication.body.code, 'MANDATE_REQUIRED');
    saveGrants(ownerGrant);
    assert.equal((await read({ kind: 'decision-status', id: decision.decisionId })).effectStatus, 'PENDING');
    const applied = await acted(recordReferral);
    assert.deepEqual(await read(applied), receipt);
    const statusRef = { kind: 'decision-status', id: decision.decisionId };
    assert.equal((await read(statusRef)).effectStatus, 'PENDING');
    saveGrants(assignee);
    await act('ConfirmDecisionApplication', {
      decisionId: decision.decisionId,
      decisionRevision: decision.decisionRevision,
      targetSetDigest: receipt.targetSetDigest,
      receiptIds: [applied.id],
    });
    assert.equal((await read(statusRef)).effectStatus, 'APPLIED');

    assert.equal((await read({ kind: 'cases', id: caseId })).decisionHeadId, decision.decisionId);
    return serveDecision(caseId, decision, routed, assignee, servingAppointment);
  }
  async function serveDecision(caseId, decision, routed, assignee, servingAppointment = appointment) {
    const act = actOn(caseId);
    saveGrants({ ...grant, permission: 'evidence-submitter' });
    const proofBytes = Buffer.from('Synthetic personal delivery record for ' + decision.decisionId);
    const proofId = randomUUID(),
      proofDigest = 'sha256:' + createHash('sha256').update(proofBytes).digest('hex');
    const evidencePayload = { uploadId: proofId, expectedSize: String(proofBytes.length), expectedDigest: proofDigest };
    await acted(command('BeginBlobUpload', { ...evidencePayload, scope, mediaType: 'text/plain' }));
    assert.equal(
      (
        await call('PUT', '/blob-uploads/' + proofId + '/content', proofBytes, {
          'content-type': 'application/octet-stream',
          'content-range': `bytes 0-${proofBytes.length - 1}/${proofBytes.length}`,
        })
      ).status,
      200,
    );
    await acted(command('CompleteBlobUpload', evidencePayload));
    saveGrants(assignee);
    const serviceNotice = example('RecordDecisionNotice').notice,
      recipient = routed.reportedByRef,
      servedContentDigest = digest(decision);
    const deliveredAt = new Date().toISOString();
    Object.assign(serviceNotice, {
      caseId,
      noticeId: randomUUID(),
      decisionId: decision.decisionId,
      servedContentDigest,
      recipientRefs: [recipient],
      channel: 'PERSONAL_DELIVERY',
      fact: {
        occurredAt: deliveredAt,
        recordedAt: deliveredAt,
        uncertaintyMs: null,
        basis: 'OFFICIAL_ATTESTATION',
        evidenceRefs: [{ kind: 'NOTICE_PROOF', digest: proofDigest }],
      },
    });
    Object.assign(serviceNotice.service, {
      event: 'DISPATCHED',
      decisionRevision: decision.decisionRevision,
      decisionDigest: servedContentDigest,
      recordingAppointmentId: servingAppointment.appointmentId,
      appointmentGeneration: servingAppointment.generation,
    });
    if (decision.recordOrigin === 'VERIFIED_EXTERNAL_FACT') {
      const premature = {
        ...serviceNotice,
        fact: { ...serviceNotice.fact, occurredAt: new Date(Date.parse(grant.validFrom) - 1).toISOString() },
      };
      assert.equal(
        (await send({ ...command('RecordDecisionNotice', { notice: premature }), targetId: caseId })).body.code,
        'NOTICE_TIME_INVALID',
      );
    }
    const sent = await read(await act('RecordDecisionNotice', { notice: serviceNotice }));
    const decisionStatus = { kind: 'decision-status', id: decision.decisionId };
    assert.equal((await read(decisionStatus)).noticeState, 'PENDING');
    await onDispatched?.({ caseId, act, sent, serviceNotice, assignee, decisionStatus, routed });
    const receivedNotice = {
      ...serviceNotice,
      noticeId: randomUUID(),
      service: { ...serviceNotice.service, event: 'RECEIVED', sourceNoticeId: sent.noticeId, receivedByRef: recipient },
    };
    await read(await act('RecordDecisionNotice', { notice: receivedNotice }));
    const confirmedStatus = await read(decisionStatus);
    assert.equal(confirmedStatus.noticeState, 'RECIPIENTS_CONFIRMED');
    assert.equal(confirmedStatus.effectStatus, 'APPLIED');
    return proofDigest;
  }
  return { buildProposal, draft, applyAndServe, serveDecision };
}

export async function adoptAppealFee(node, { refs, meetingContext }) {
  const { registrar, register, routingPolicy } = meetingContext;
  node.saveGrants(registrar);
  const bundle = appealFeeBundle(meetingContext.bundle, routingPolicy);
  seal(bundle, 'bundleDigest');
  await register('RegisterProcedureBundle', { bundle, authorityEvidence: refs }, bundle.bundleId);
  const manifest = await reviseEdition(meetingContext, refs, {
    bundle,
    impact: 'Review the new appeal fee and ordinary appeal procedure.',
  });
  return { ...meetingContext, manifest, bundle };
}

export function individualAuthority(individual, appointment) {
  return {
    policyId: individual.policyId,
    policyRevision: individual.policyRevision,
    appointmentIds: [appointment.appointmentId],
    individualAppointmentGeneration: appointment.generation,
    panelSnapshotId: null,
    ballotIds: [],
    castingVoteId: null,
    consultationIds: [],
    externalVerificationId: null,
  };
}

/** One fresh office case decided under a specified edition, without a separate application or appeal. */
export async function issueOfficeDecision(node, refs, meetingContext, assignedIds = []) {
  const { grant, saveGrants } = node;
  const { appointment, routingPolicy: individual } = meetingContext;
  const { scope } = appointment;
  const commands = officeCommands(node);
  const { read, actOn } = commands;
  const { draft } = officeDecisions(node, meetingContext, commands);
  const caseId = randomUUID();
  const official = { ...grant, permission: 'procedure-official', personId: appointment.personId };
  saveGrants({ ...grant, permission: 'case-clerk' });
  const original = await actOn(caseId)('RecordCaseReceipt', {
    ...example('RecordCaseReceipt'),
    caseId: caseId,
    caseKind: individual.decisionKind,
    scope,
    evidenceRefs: refs,
  });
  saveGrants({ ...official, caseIds: [caseId, ...assignedIds] });
  const act = actOn(caseId);
  const routed = await read(
    await act('RouteCase', {
      ...example('RouteCase'),
      caseId: caseId,
      policyId: individual.policyId,
      bodyId: null,
      expectedCaseRevision: '1',
      admissibility: 'ADMISSIBLE',
    }),
  );
  const cut = await read(
    await act('FreezeCaseRecord', {
      scope,
      caseId: caseId,
      expectedCaseRevision: routed.caseRevision,
      evidenceIds: [],
      partySubmissionIds: [],
    }),
  );
  const proposal = await draft(caseId, routed, cut, individual);
  const decision = await read(
    await act('IssueDecision', {
      authority: individualAuthority(individual, appointment),
      expectedDecisionHeadId: null,
      proposalId: proposal.proposalId,
      proposalDigest: proposal.proposalDigest,
      expectedCaseRevision: routed.caseRevision,
    }),
  );

  return { caseId, original, decision };
}
