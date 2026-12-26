// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';

import { issuePanelRuling } from './panel-ruling.mjs';

export async function registerFinalsProcedure({ policy, individual, appointment, secondMember, register, refs, doc }) {
  const jury = {
    ...policy,
    policyId: randomUUID(),
    decisionKind: 'FINAL_EST_COMPLAINT',
    appealPolicyId: randomUUID(),
    authorityRoles: ['FINALS_PROTEST_JURY'],
    requiredSeats: [{ role: 'FINALS_PROTEST_JURY', count: 1 }],
  };
  const examinerPolicy = {
    ...individual,
    policyId: randomUUID(),
    decisionKind: 'APPEAL',
    authorityRoles: ['JURY_OF_APPEAL'],
    requiredSeats: [{ role: 'JURY_OF_APPEAL', count: 1 }],
    permittedEffectKinds: ['SET_ADMISSIBILITY'],
  };
  const correction = {
    ...individual,
    policyId: randomUUID(),
    decisionKind: 'CLERICAL_CORRECTION',
    authorityRoles: ['ORGANIZER'],
    requiredSeats: [{ role: 'ORGANIZER', count: 1 }],
  };
  for (const policy of [jury, examinerPolicy, correction])
    await register('RegisterAuthorityPolicy', { policy, approvalEvidence: refs }, policy.policyId);
  const members = [appointment, secondMember].map((member) => ({
    ...member,
    appointmentId: randomUUID(),
    personId: randomUUID(),
    role: 'FINALS_PROTEST_JURY',
  }));
  const examiner = { ...appointment, appointmentId: randomUUID(), personId: randomUUID(), role: 'JURY_OF_APPEAL' };
  for (const member of [...members, examiner])
    await register('RegisterOfficialAppointment', { appointment: member }, member.appointmentId, {
      qualificationEvidenceRefs: refs,
      compatibilityEvidenceRefs: refs,
    });
  return {
    jury,
    examinerPolicy,
    correction,
    members,
    examiner,
    finalityRule: { ...doc, clause: 'Finality of finals protest jury decisions' },
  };
}

export async function issueFinalsDecision({ procedure, panelTools, scope, grant, official, draft, previousAuthority }) {
  const { jury, members } = procedure;
  const { actOn, saveGrants, example, read, refs, desk, command, send, policy: scoringPolicy } = panelTools;
  const caseId = randomUUID(),
    act = actOn(caseId);
  saveGrants({ ...grant, permission: 'case-clerk' });
  const received = await read(
    await act('RecordCaseReceipt', {
      ...example('RecordCaseReceipt'),
      caseId,
      scope,
      caseKind: jury.decisionKind,
      facts:
        'The applicant reports a discrepancy in the finals electronic display and requests review of the device record.',
      evidenceRefs: refs,
    }),
  );
  const route = {
    ...example('RouteCase'),
    caseId,
    expectedCaseRevision: '1',
    policyId: jury.policyId,
    bodyId: null,
    admissibility: 'UNDECIDED',
  };
  const tryRoute = (changes) => send({ ...command('RouteCase', { ...route, ...changes }), targetId: caseId });
  saveGrants({ ...official, caseIds: [caseId] });
  assert.deepEqual((await desk(caseId)).deskActions.routePolicyIds, []);
  assert.equal((await tryRoute({ policyId: scoringPolicy.policyId })).body.code, 'JURISDICTION_MISMATCH');
  const chair = { ...official, caseIds: [caseId], personId: members[0].personId };
  saveGrants(chair);
  const first = await desk(caseId);
  assert.deepEqual(first.deskActions.routePolicyIds, [jury.policyId]);
  const [hearing] = first.deskActions.hearingPolicies;
  assert.deepEqual(hearing.authorityRoles, ['FINALS_PROTEST_JURY']);
  assert.equal(hearing.method, 'PANEL');
  assert.equal(
    (await tryRoute({ policyPin: { ...hearing.policyPin, manifestDigest: digest('older rule edition') } })).body.code,
    'ROUTING_STALE',
  );
  assert.equal(
    (await tryRoute({ policyPin: { ...hearing.policyPin, policyRevision: '999' } })).body.code,
    'ROUTING_STALE',
  );
  assert.equal((await desk(caseId)).caseRevision, received.caseRevision);
  const pending = await read(
    await act('RouteCase', {
      ...route,
      policyPin: hearing.policyPin,
      routeReason: 'Refer the device complaint to the finals protest jury for examination.',
    }),
  );
  assert.equal(pending.admissibility, 'UNDECIDED');
  assert.deepEqual((await desk(caseId)).deskActions.hearingPolicies, [hearing]);
  const routed = await read(
    await act('RouteCase', {
      ...route,
      expectedCaseRevision: pending.caseRevision,
      policyPin: hearing.policyPin,
      admissibility: 'ADMISSIBLE',
      routeReason: 'The assigned jury examined the complaint and admitted it for hearing.',
    }),
  );
  assert.equal(routed.admissibility, 'ADMISSIBLE');
  assert.equal(routed.receiptNumber, received.receiptNumber);
  assert.equal(routed.facts, received.facts);
  assert.deepEqual((await desk(caseId)).deskActions.routePolicyIds, []);
  const cut = await read(
    await act('FreezeCaseRecord', {
      scope,
      caseId,
      expectedCaseRevision: routed.caseRevision,
      evidenceIds: [],
      partySubmissionIds: [],
    }),
  );
  const { decision } = await issuePanelRuling({
    ...panelTools,
    policy: jury,
    caseId,
    routed,
    cut,
    proposal: await draft(caseId, routed, cut, jury),
    members,
    official: chair,
    previousAuthority,
  });
  return decision;
}

export async function verifyFinalsRemedy({
  procedure,
  original,
  manifest,
  updated,
  panelTools,
  scope,
  grant,
  official,
  firstIssue,
  buildProposal,
  applyAndServe,
  desk,
}) {
  const { correction, examinerPolicy, examiner, finalityRule } = procedure;
  const reporterId = randomUUID();
  const { actOn, saveGrants, read, example, seal } = panelTools;
  const caseId = randomUUID(),
    act = actOn(caseId);
  saveGrants({ ...grant, permission: 'case-clerk' });
  const receipt = await read(
    await act('RecordAppealReceipt', {
      ...example('RecordAppealReceipt'),
      caseId,
      scope,
      targetDecisionId: original.decisionId,
      grounds: 'The applicant seeks an ordinary appeal against the finals protest jury ruling.',
      reportedByRef: reporterId,
      representation: { representativeRef: null, relationship: 'Claims to represent the team; mandate unconfirmed.' },
    }),
  );
  const assignee = { ...official, personId: examiner.personId, caseIds: [caseId, original.proposal.caseId] };
  saveGrants(assignee);
  const { appealReview } = (await desk(caseId)).deskActions;
  assert.deepEqual(appealReview.standing, ['ATHLETE']);
  assert.equal(receipt.representation.representativeRef, null);
  assert.equal(receipt.reportedByRef, reporterId);
  assert.equal(receipt.admissibility, 'UNDECIDED');
  assert.equal(appealReview.ordinaryAppealAllowed, false);
  assert.equal(appealReview.issuedManifestDigest, digest(manifest));
  assert.deepEqual(appealReview.finalityRuleRefs, [finalityRule]);
  assert.deepEqual(appealReview.correctionAuthority, {
    policyId: correction.policyId,
    policyRevision: correction.policyRevision,
    authorityRoles: correction.authorityRoles,
  });
  const routed = await read(
    await act('RouteCase', {
      ...example('RouteCase'),
      caseId,
      expectedCaseRevision: '1',
      bodyId: null,
      policyId: examinerPolicy.policyId,
      admissibility: 'UNDECIDED',
      routeReason: 'Determine admissibility under the finals ruling’s adopted procedure.',
    }),
  );
  const cut = await read(
    await act('FreezeCaseRecord', {
      scope,
      caseId,
      expectedCaseRevision: routed.caseRevision,
      evidenceIds: [],
      partySubmissionIds: [],
    }),
  );
  const proposal = buildProposal(caseId, routed, cut, examinerPolicy, updated);
  proposal.findings = 'The request identifies the earlier finals protest jury decision.';
  proposal.reasoning = 'The adopted finals provision excludes an ordinary appeal of this ruling.';
  proposal.ruleRefs = [finalityRule];
  proposal.effects = [
    {
      effectId: randomUUID(),
      kind: 'SET_ADMISSIBILITY',
      target: proposal.affectedTargets[0],
      payload: { caseId, status: 'INADMISSIBLE', deadlineDispositionId: null },
    },
  ];
  seal(proposal, 'proposalDigest');
  await act('DraftDecision', { proposal });
  const ruling = await read(
    await act('IssueDecision', {
      proposalId: proposal.proposalId,
      proposalDigest: proposal.proposalDigest,
      expectedCaseRevision: routed.caseRevision,
      expectedDecisionHeadId: null,
      authority: {
        ...firstIssue.payload.authority,
        policyId: examinerPolicy.policyId,
        policyRevision: examinerPolicy.policyRevision,
        appointmentIds: [examiner.appointmentId],
        individualAppointmentGeneration: examiner.generation,
      },
    }),
  );
  assert.deepEqual(ruling.appealReview, appealReview);
  await applyAndServe(caseId, ruling, routed, assignee, examiner);
  const status = await read({ kind: 'decision-status', id: ruling.decisionId });
  for (const id of status.noticeIds) {
    const notice = await read({ kind: 'notices', id });
    assert.equal(notice.servedContentDigest, digest(ruling));
    assert.deepEqual(notice.recipientRefs, [receipt.reportedByRef]);
  }
  const result = await desk(caseId);
  assert.equal(result.admissibility, 'INADMISSIBLE');
  assert.equal(result.receiptNumber, receipt.receiptNumber);
  assert.deepEqual(result.deskActions.appealReview, ruling.appealReview);
  saveGrants({ ...official, personId: procedure.members[0].personId, caseIds: [original.proposal.caseId] });
  assert.deepEqual(await read({ kind: 'decisions', id: original.decisionId }), original);
}
