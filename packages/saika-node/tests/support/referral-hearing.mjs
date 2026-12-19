// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';

import { registerFinalsProcedure, issueFinalsDecision, verifyFinalsRemedy } from './finals-appeal.mjs';
import { verifyManualOutcome } from './manual-outcome.mjs';
import { startTestNode } from './node-harness.mjs';
import { officeCommands, officeDecisions } from './office-procedure.mjs';
import { issuePanelRuling } from './panel-ruling.mjs';
import {
  adoption,
  attestation,
  authorityPin,
  example,
  registrationApproval,
  registerSpecialist,
  reviseEdition,
  seal,
  meetingAppointment,
  meetingBundle,
} from './procedure-fixtures.mjs';

/**
 * Starts a node with an uploaded document and a filed case, then runs the referral hearing. Scenarios that build
 * on its decisions, handed-over cases or later rule edition start here; the others start from meetingWorld
 * (support/meeting-world.mjs), which is much quicker.
 * @param {import('node:test').TestContext} t
 */
export async function heardOffice(t) {
  const node = await startTestNode(t);
  const { call, command, send, grant, saveGrants, approve, config } = node;
  const content = Buffer.from('record');
  const sha256 = 'sha256:' + createHash('sha256').update(content).digest('hex');
  const upload = { uploadId: randomUUID(), expectedDigest: sha256, expectedSize: '6' };
  const scope = { meetId: config.meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  assert.equal((await send(command('BeginBlobUpload', { ...upload, mediaType: 'text/plain', scope }))).status, 200);
  const headers = { 'content-type': 'application/octet-stream', 'content-range': 'bytes 0-5/6' };
  assert.equal((await call('PUT', '/blob-uploads/' + upload.uploadId + '/content', content, headers)).status, 200);
  assert.equal((await send(command('CompleteBlobUpload', upload))).status, 200);
  const refs = [{ kind: 'DOCUMENT', digest: upload.expectedDigest }];
  saveGrants({ ...grant, permission: 'case-clerk' });
  const filing = example('RecordCaseReceipt');
  filing.scope.meetId = config.meetId;
  assert.equal((await send(command('RecordCaseReceipt', filing))).status, 200);
  const handover = await verifyReferralHearing({
    call,
    command,
    send,
    grant,
    saveGrants,
    approve,
    refs,
    config,
    restart: () => node.restart('ACTIVE'),
  });
  return { node, refs, uploadId: upload.uploadId, filing, handover };
}

export async function verifyReferralHearing({
  call,
  command,
  send,
  grant,
  saveGrants,
  approve,
  refs,
  config,
  restart,
}) {
  const { workspaceId, meetId } = config;
  const scope = { meetId, coverage: 'MEET', cellIds: [], eventIds: [], roundIds: [], attemptIds: [] };
  const caseId = randomUUID(),
    authorityId = randomUUID();
  const node = { send, call, command, grant, saveGrants, config };
  const commands = officeCommands(node);
  const { acted, read, desk, actOn } = commands;
  const contestedCaseId = caseId;
  const act = actOn(caseId);
  const registrar = { ...grant, permission: 'authority-registrar' };
  const register = async (op, payload, targetId, extra = {}) => {
    approve(registrationApproval({ workspaceId, meetId, grant, authorityId, refs }, op, payload, extra));
    return acted({ ...command(op, payload), targetId });
  };
  const { manifest } = example('ConfirmRuleManifest');
  const { policy } = example('RegisterAuthorityPolicy');
  const doc = { ...policy.ruleRefs[0], documentDigest: refs[0].digest, verification: 'EVENT_ADOPTED' };
  saveGrants(registrar);
  const appointment = meetingAppointment({ scope, grant, authorityId, doc, refs });
  await register('RegisterOfficialAppointment', { appointment }, appointment.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  const secondMember = {
    ...appointment,
    appointmentId: randomUUID(),
    personId: randomUUID(),
    eligibleFunctions: ['RecordBallot'],
  };
  await register('RegisterOfficialAppointment', { appointment: secondMember }, secondMember.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  const appealPanel = [appointment, secondMember].map((member) => ({
    ...member,
    personId: randomUUID(),
    appointmentId: randomUUID(),
  }));
  for (const member of appealPanel)
    await register('RegisterOfficialAppointment', { appointment: member }, member.appointmentId, {
      qualificationEvidenceRefs: refs,
      compatibilityEvidenceRefs: refs,
    });
  const delegate = { ...appointment, appointmentId: randomUUID(), personId: randomUUID(), role: 'TECHNICAL_DELEGATE' };
  await register('RegisterOfficialAppointment', { appointment: delegate }, delegate.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  Object.assign(policy, {
    scope,
    decisionKind: 'SCORE_PROTEST',
    method: 'PANEL',
    minimumDistinctMembers: 2,
    quorumRequired: 2,
    requiredSeats: [{ role: appointment.role, count: 1 }],
    authorityRoles: [appointment.role],
    ruleRefs: [doc],
    ballotReplacement: 'BEFORE_CLOSE',
    outstandingBallots: 'REQUIRE_ALL_PRESENT',
    permittedEffectKinds: ['REFERRAL_ONLY', 'SET_ADMISSIBILITY'],
  });
  await register('RegisterAuthorityPolicy', { policy, approvalEvidence: refs }, policy.policyId);
  const individual = {
    ...policy,
    policyId: randomUUID(),
    method: 'INDIVIDUAL',
    minimumDistinctMembers: 1,
    quorumRequired: 1,
    decisionKind: 'OTHER',
    permittedEffectKinds: ['REFERRAL_ONLY', 'MANUAL_OUTCOME_ONLY'],
  };
  await register('RegisterAuthorityPolicy', { policy: individual, approvalEvidence: refs }, individual.policyId);
  const finalsProcedure = await registerFinalsProcedure({
    policy,
    individual,
    appointment,
    secondMember,
    register,
    refs,
    doc,
  });
  const bundle = meetingBundle(scope, doc, policy);
  const [finalityRule] = bundle.appealPolicies[0].finalityRuleRefs;
  bundle.appealPolicies.push({
    ...bundle.appealPolicies[0],
    policyId: finalsProcedure.jury.appealPolicyId,
    admissibilityAuthorityPolicyId: finalsProcedure.examinerPolicy.policyId,
    correctionAuthorityPolicyId: finalsProcedure.correction.policyId,
    finalityRuleRefs: [finalsProcedure.finalityRule],
  });
  seal(bundle, 'bundleDigest');
  await register('RegisterProcedureBundle', { bundle, authorityEvidence: refs }, bundle.bundleId);
  Object.assign(manifest, {
    scope,
    ...adoption(doc, grant.validFrom),
    authorityPolicyPins: [
      individual,
      policy,
      finalsProcedure.jury,
      finalsProcedure.examinerPolicy,
      finalsProcedure.correction,
    ]
      .map(authorityPin)
      .sort((a, b) => a.policyId.localeCompare(b.policyId)),
    procedureBundleDigest: bundle.bundleDigest,
    calculationBundleDigest: refs[0].digest,
    verifiedByAppointmentIds: [appointment.appointmentId],
  });
  await register('ConfirmRuleManifest', { manifest, expectedManifestRevision: '0' }, manifest.manifestId, {
    verifierAttestations: [attestation(appointment, refs)],
  });
  const originalEditionConfirmedAt = new Date().toISOString();
  const { buildProposal, draft, applyAndServe, serveDecision } = officeDecisions(
    node,
    { appointment, manifest },
    commands,
    checkDisputedService,
  );
  saveGrants({ ...grant, permission: 'case-clerk' });
  const firstId = randomUUID();
  const firstAct = actOn(firstId);
  const firstRef = await firstAct('RecordCaseReceipt', {
    ...example('RecordCaseReceipt'),
    caseId: firstId,
    caseKind: individual.decisionKind,
    scope,
    evidenceRefs: refs,
  });
  const official = {
    ...grant,
    permission: 'procedure-official',
    personId: appointment.personId,
    caseIds: [firstId, caseId],
  };
  saveGrants(official);
  await firstAct('RouteCase', {
    ...example('RouteCase'),
    caseId: firstId,
    expectedCaseRevision: '1',
    bodyId: null,
    policyId: individual.policyId,
    admissibility: 'ADMISSIBLE',
  });
  const firstCase = await read(firstRef);
  const firstCut = await read(
    await firstAct('FreezeCaseRecord', {
      scope,
      caseId: firstId,
      expectedCaseRevision: firstCase.caseRevision,
      evidenceIds: [],
      partySubmissionIds: [],
    }),
  );
  const firstProposal = await draft(firstId, firstCase, firstCut, individual);
  const incomplete = { ...firstProposal, proposalId: randomUUID(), reasoning: '　' };
  seal(incomplete, 'proposalDigest');
  const refused = await send({ ...command('DraftDecision', { proposal: incomplete }), targetId: firstId });
  assert.equal(refused.body.code, 'DECISION_BASIS_REQUIRED');
  assert.equal((await call('GET', '/resources/decision-proposals/' + incomplete.proposalId)).status, 404);
  const review = await firstAct('OpenDeliberation', {
    caseId: firstId,
    panelId: null,
    authorityPolicyId: individual.policyId,
    evidenceCutDigest: firstCut.cutDigest,
    proposalId: firstProposal.proposalId,
  });
  assert.deepEqual(await read(review), firstProposal);
  assert.equal((await call('GET', '/resources/individual-reviews')).body.items[0].id, firstProposal.proposalId);
  const individualReviewRef = { kind: 'individual-reviews', id: firstProposal.proposalId };
  const personalReview = await read(individualReviewRef);
  assert.equal(personalReview.state, 'READY');
  assert.equal(personalReview.personId, official.personId);
  const firstIssue = {
    ...command('IssueDecision', {
      proposalId: firstProposal.proposalId,
      proposalDigest: firstProposal.proposalDigest,
      expectedCaseRevision: firstCase.caseRevision,
      expectedDecisionHeadId: null,
      authority: {
        policyId: individual.policyId,
        policyRevision: individual.policyRevision,
        appointmentIds: [appointment.appointmentId],
        individualAppointmentGeneration: appointment.generation,
        panelSnapshotId: null,
        ballotIds: [],
        castingVoteId: null,
        consultationIds: [],
        externalVerificationId: null,
      },
    }),
    targetId: firstId,
  };
  const unappointedPerson = randomUUID();
  saveGrants({ ...official, personId: unappointedPerson });
  const deniedIssue = await send({ ...firstIssue, commandId: randomUUID() });
  assert.equal(deniedIssue.status, 403);
  assert.equal(deniedIssue.body.code, 'MANDATE_REQUIRED');
  saveGrants({ ...grant, permission: 'case-clerk' });
  assert.equal((await read({ kind: 'cases', id: firstId })).decisionHeadId, null);
  saveGrants(official);
  const firstDecisionRef = await acted(firstIssue);
  const firstDecision = await read(firstDecisionRef);
  assert.equal((await read(individualReviewRef)).state, 'CASE_DECIDED');
  assert.deepEqual(firstDecision.decidedByPersonIds, [official.personId]);
  assert.deepEqual(firstDecision.authority.ballotIds, []);
  await applyAndServe(firstId, firstDecision, firstCase, official);
  const firstService = await read({ kind: 'decision-status', id: firstDecision.decisionId });
  const receivedNotice = await read({ kind: 'notices', id: firstService.noticeIds.at(-1) });
  assert.equal(receivedNotice.service.event, 'RECEIVED');
  assert.equal((await send(firstIssue)).body.replayed, true);

  saveGrants({ ...grant, permission: 'case-clerk' });
  const caseRef = await act('RecordCaseReceipt', {
    ...example('RecordCaseReceipt'),
    caseId,
    caseKind: policy.decisionKind,
    medium: 'PAPER',
    facts: 'Written challenge to individual decision ' + firstDecision.decisionId,
    scope,
    evidenceRefs: refs,
  });
  saveGrants(official);
  assert.equal((await call('GET', '/capabilities', null, { 'If-Saika-Person': randomUUID() })).status, 412);
  const capabilities = await call('GET', '/capabilities', null, { 'If-Saika-Person': official.personId });
  assert.equal(capabilities.status, 200);
  assert.equal(capabilities.body.personId, official.personId);
  await act('RouteCase', {
    ...example('RouteCase'),
    caseId,
    bodyId: null,
    expectedCaseRevision: '1',
    policyId: policy.policyId,
    admissibility: 'ADMISSIBLE',
  });
  await act('LinkCases', {
    caseIds: [caseId, firstId],
    relation: 'SAME_INCIDENT',
    reason: 'Written challenge to the individual ruling.',
  });
  assert.deepEqual((await read(firstRef)).relatedCaseIds, [caseId]);
  const routed = await read(caseRef);
  const cut = await read(
    await act('FreezeCaseRecord', {
      scope,
      caseId,
      expectedCaseRevision: routed.caseRevision,
      evidenceIds: [],
      partySubmissionIds: [],
    }),
  );
  const panelTools = { example, seal, actOn, read, desk, send, command, acted, saveGrants, refs, policy };
  const { decision, issue } = await issuePanelRuling({
    ...panelTools,
    caseId,
    routed,
    cut,
    proposal: await draft(caseId, routed, cut, policy),
    members: [appointment, secondMember],
    official,
    previousAuthority: firstDecision.authority,
  });
  const originalStatus = { kind: 'decision-status', id: decision.decisionId };
  const statusBeforeFiling = await read(originalStatus);
  assert.equal(statusBeforeFiling.effectStatus, 'PENDING');
  assert.deepEqual(statusBeforeFiling.stayedEffectIds, []);
  saveGrants({ ...grant, permission: 'case-clerk' });
  const appealId = randomUUID();
  const appealCommand = {
    ...command('RecordAppealReceipt', {
      ...example('RecordAppealReceipt'),
      caseId: appealId,
      targetDecisionId: decision.decisionId,
      scope,
      grounds: 'The applicant asks for a review despite the ordinary appeal restriction.',
      receiptEvidence: example('RecordCaseReceipt').receiptEvidence,
    }),
    targetId: appealId,
  };
  const appeal = await read(await acted(appealCommand));
  assert.equal(appeal.appealedDecisionId, decision.decisionId);
  assert.equal(appeal.admissibility, 'UNDECIDED');
  assert.equal(appeal.caseRevision, '1');
  assert.equal((await acted(appealCommand)).id, appealId);
  assert.equal((await read(caseRef)).decisionHeadId, decision.decisionId);
  saveGrants(official);
  assert.deepEqual(await read(originalStatus), statusBeforeFiling);
  assert.deepEqual(await read({ kind: 'decisions', id: decision.decisionId }), decision);
  const proofDigest = await applyAndServe(caseId, decision, routed, official);
  assert.deepEqual(await read(firstDecisionRef), firstDecision);
  async function checkDisputedService({ caseId, act, sent, serviceNotice, assignee, decisionStatus, routed }) {
    if (caseId !== contestedCaseId) return;
    const failed = await read(
      await act('RecordDecisionNotice', {
        notice: {
          ...serviceNotice,
          noticeId: randomUUID(),
          service: { ...serviceNotice.service, event: 'UNDELIVERABLE', sourceNoticeId: sent.noticeId },
        },
      }),
    );
    const successor = { ...assignee, personId: appealPanel[0].personId, caseIds: [appealId, caseId] };
    saveGrants({ ...successor, caseIds: [appealId] });
    assert.equal((await desk(appealId)).deskActions.appealSource, undefined);
    saveGrants(successor);
    const pendingAppeal = await desk(appealId);
    assert.equal(pendingAppeal.admissibility, 'UNDECIDED');
    assert.equal(pendingAppeal.receiptNumber, appeal.receiptNumber);
    assert.deepEqual(pendingAppeal.deskActions.appealSource, {
      caseId,
      receiptNumber: routed.receiptNumber,
      deadlinePolicy: null,
      service: {
        statusRevision: (await read(decisionStatus)).statusRevision,
        noticeState: 'PENDING',
        noticeIds: [sent.noticeId, failed.noticeId],
      },
    });
    const evidence = await read({ kind: 'notices', id: failed.noticeId });
    assert.equal(evidence.service.event, 'UNDELIVERABLE');
    assert.equal(evidence.legalTriggerPolicyId, null);
    assert.deepEqual(evidence.fact.evidenceRefs, serviceNotice.fact.evidenceRefs);
    saveGrants(assignee);
  }
  const beforeReferral = await read(caseRef);
  const officialDesk = () => call('GET', '/resources/cases/' + caseId + '?deskActions=1');
  assert.deepEqual((await officialDesk()).body.deskActions.referralAuthorities, ['Meet records office']);
  await act('ReferToExternalAuthority', {
    caseId,
    expectedCaseRevision: beforeReferral.caseRevision,
    authorityName: 'Meet records office',
    reason: 'Send the case to the office named in the decision.',
    affectedScope: scope,
    evidenceRefs: refs,
  });
  const referred = (await officialDesk()).body;
  assert.equal(referred.lifecycle, 'REFERRED');
  assert.equal(referred.deskActions.canCloseHandover, true);
  assert.equal(referred.deskActions.canCloseAfterReferral, false);
  const closure = {
    caseId,
    expectedCaseRevision: referred.caseRevision,
    decisionId: decision.decisionId,
    reason: 'The receiving officer confirmed custody.',
    closure: 'REFERRED',
    applicationBarrierId: referred.deskActions.applicationBarrierId,
    noticeIds: referred.deskActions.noticeIds,
    handover: {
      referralId: referred.referral.referralId,
      responsiblePersonId: randomUUID(),
      nextAction: 'Review transferred file.',
      outstandingObligations: [],
      acceptanceEvidence: [{ kind: 'SIGNED_MINUTES', digest: proofDigest }],
      notificationEvidence: [{ kind: 'NOTICE_PROOF', digest: proofDigest }],
    },
  };
  assert.equal(
    (await send({ ...command('CloseProcedureCase', closure), targetId: caseId })).body.code,
    'CLOSURE_OBLIGATIONS_PENDING',
  );
  assert.deepEqual((await officialDesk()).body, referred);
  closure.closure = 'CLOSED_UNRESOLVED';
  closure.handover.outstandingObligations = ['The separate appeal remains open.'];
  const finish = { ...command('CloseProcedureCase', closure), targetId: caseId };
  await acted(finish);
  assert.equal((await send(finish)).body.replayed, true);
  assert.equal((await read(caseRef)).closureRecord.closure, 'CLOSED_UNRESOLVED');
  saveGrants({ ...grant, permission: 'case-clerk' });
  assert.equal((await read({ kind: 'cases', id: appealId })).lifecycle, 'OPEN');
  saveGrants({ ...official, caseIds: [randomUUID()] });
  assert.equal((await call('GET', '/commands/' + issue.commandId)).status, 404);
  await verifyManualOutcome({
    restart,
    serveDecision,
    call,
    command,
    send,
    acted,
    read,
    actOn,
    draft,
    saveGrants,
    grant,
    official,
    config,
    refs,
    individual,
    scope,
    filing: example('RecordCaseReceipt'),
    authority: firstIssue.payload.authority,
  });
  const finalsOriginal = await issueFinalsDecision({
    procedure: finalsProcedure,
    panelTools,
    scope,
    grant,
    official,
    draft,
    previousAuthority: decision.authority,
  });
  const pendingId = randomUUID();
  const eventScope = { ...scope, coverage: 'EVENTS', eventIds: [randomUUID()] };
  saveGrants({ ...grant, permission: 'case-clerk' });
  await actOn(pendingId)('RecordCaseReceipt', {
    ...example('RecordCaseReceipt'),
    caseId: pendingId,
    caseKind: policy.decisionKind,
    scope: eventScope,
    evidenceRefs: refs,
  });
  const reviewingOfficial = { ...official, caseIds: [pendingId] };
  saveGrants(reviewingOfficial);
  const originalOption = (await desk(pendingId)).deskActions.hearingPolicies[0];
  const pendingRoute = {
    ...example('RouteCase'),
    caseId: pendingId,
    expectedCaseRevision: '1',
    bodyId: null,
    admissibility: 'UNDECIDED',
    policyPin: originalOption.policyPin,
    policyId: originalOption.policyId,
  };
  saveGrants(registrar);
  const otherJury = {
    ...appointment,
    appointmentId: randomUUID(),
    personId: randomUUID(),
    scope: { ...eventScope, eventIds: [randomUUID()] },
  };
  await register('RegisterOfficialAppointment', { appointment: otherJury }, otherJury.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  saveGrants({ ...reviewingOfficial, personId: otherJury.personId });
  const unrelatedDesk = await call('GET', '/resources/cases/' + pendingId + '?deskActions=1');
  assert.equal(unrelatedDesk.body.code, 'MANDATE_REQUIRED');
  assert.equal(
    (await send({ ...command('RouteCase', pendingRoute), targetId: pendingId })).body.code,
    'MANDATE_REQUIRED',
  );
  saveGrants({ ...grant, permission: 'case-clerk' });
  const stillPending = await read({ kind: 'cases', id: pendingId });
  assert.equal(stillPending.caseRevision, '1');
  assert.equal(stillPending.lifecycle, 'OPEN');
  assert.equal(stillPending.decisionHeadId, null);
  saveGrants(reviewingOfficial);
  const pendingCase = await read(await actOn(pendingId)('RouteCase', pendingRoute));
  assert.equal(pendingCase.receiptNumber, stillPending.receiptNumber);
  assert.equal(pendingCase.lifecycle, 'ROUTED');
  assert.deepEqual(pendingCase.scope, eventScope);
  saveGrants(registrar);
  const specialist = await registerSpecialist(register, policy, refs);
  const newBundle = structuredClone(bundle);
  newBundle.bundleId = randomUUID();
  Object.assign(newBundle.appealPolicies[0], {
    ordinaryAppealAllowed: true,
    meritsAuthorityPolicyId: individual.policyId,
    admissibilityAuthorityPolicyId: individual.policyId,
  });
  const appealFee = {
    policyId: randomUUID(),
    scope,
    caseKind: 'APPEAL',
    currency: 'EUR',
    liabilityMinorUnits: '8500',
    ruleRefs: [doc],
    waiverRuleRefs: [],
  };
  newBundle.feePolicies = [appealFee];
  newBundle.appealPolicies[0].feePolicyRef = appealFee.policyId;
  newBundle.appealPolicies[1].correctionAuthorityPolicyId = null;
  newBundle.appealPolicies[1].standing = ['TEAM_REPRESENTATIVE'];
  const reportDeadline = {
    policyId: randomUUID(),
    trigger: 'FIXED_TIME',
    fixedAt: new Date(Date.now() + 86400000).toISOString(),
    durationSeconds: null,
    boundary: 'INCLUSIVE',
    ruleRefs: [doc],
    lateReceiptHandling: 'RECORD_THEN_ADMISSIBILITY_REVIEW',
  };
  newBundle.deadlinePolicies.push(reportDeadline);
  newBundle.reportPolicies = [
    { reportKind: 'TD', recipient: 'Technical office', caseKinds: [specialist.decisionKind], clause: 'T-8' },
    {
      reportKind: 'JURY_CHAIR',
      recipient: 'Jury secretariat',
      caseKinds: ['APPEAL', policy.decisionKind, individual.decisionKind],
      clause: 'J-6',
    },
  ].map(({ clause, ...report }) => ({
    ...report,
    scope,
    policyId: randomUUID(),
    ruleRefs: [{ ...doc, clause }],
    allowedChannels: ['OFFICE_REGISTER'],
    deadlinePolicyId: report.reportKind === 'TD' ? reportDeadline.policyId : null,
  }));
  newBundle.reportPolicies.push(
    {
      ...newBundle.reportPolicies[0],
      policyId: randomUUID(),
      reportKind: 'INCIDENT',
      authorRole: 'ORGANIZER',
      recipient: 'Incident registry',
      caseKinds: ['EMERGENCY'],
      ruleRefs: [{ ...doc, clause: 'I-4' }],
    },
    {
      ...newBundle.reportPolicies[1],
      policyId: randomUUID(),
      reportKind: 'APPEAL_REGISTER',
      authorRole: 'CLERK',
      recipient: 'Protests and appeals registry',
      caseKinds: [policy.decisionKind, 'APPEAL'],
      ruleRefs: [{ ...doc, clause: 'R-7' }],
    },
  );
  seal(newBundle, 'bundleDigest');
  await register('RegisterProcedureBundle', { bundle: newBundle, authorityEvidence: refs }, newBundle.bundleId);
  const updated = await reviseEdition({ manifest, register, appointment }, refs, {
    specialist,
    bundle: newBundle,
    impact: 'Review the revised report duties, appeal fee and specialist referral policy for pending cases.',
  });
  saveGrants(reviewingOfficial);
  const refreshed = await desk(pendingId);
  assert.equal(refreshed.receiptNumber, pendingCase.receiptNumber);
  assert.equal(refreshed.admissibility, 'UNDECIDED');
  const reviewPin = refreshed.deskActions.hearingPolicies[0].policyPin;
  assert.equal(reviewPin.manifestDigest, digest(updated));
  const admission = { ...pendingRoute, expectedCaseRevision: pendingCase.caseRevision, admissibility: 'ADMISSIBLE' };
  assert.equal((await send({ ...command('RouteCase', admission), targetId: pendingId })).body.code, 'ROUTING_STALE');
  const admitted = await read(await actOn(pendingId)('RouteCase', { ...admission, policyPin: reviewPin }));
  assert.equal(admitted.admissibility, 'ADMISSIBLE');
  const privateIds = [randomUUID(), randomUUID()];
  saveGrants({ ...grant, permission: 'case-clerk' });
  for (const id of privateIds) {
    await acted({
      ...command('RecordCaseReceipt', {
        ...example('RecordCaseReceipt'),
        caseId: id,
        caseKind: specialist.decisionKind,
        scope,
        facts: 'Private filing ' + id,
        evidenceRefs: refs,
      }),
      targetId: id,
    });
  }
  saveGrants({ ...official, caseIds: privateIds });

  for (const id of privateIds) {
    const { routePolicyIds, externalProcedures } = (await desk(id)).deskActions;
    assert.deepEqual(routePolicyIds, [specialist.policyId]);
    const policyPin = { manifestDigest: digest(updated), policyRevision: specialist.policyRevision };
    assert.deepEqual(externalProcedures, [
      {
        policyId: specialist.policyId,
        referralAuthorities: specialist.referralAuthorities,
        policyPin,
      },
    ]);
    await acted({
      ...command('RouteCase', {
        caseId: id,
        expectedCaseRevision: '1',
        policyId: specialist.policyId,
        policyPin,
        bodyId: null,
        admissibility: 'UNDECIDED',
        routeReason: 'Specialist jurisdiction',
      }),
      targetId: id,
    });
  }
  const [primary, other] = privateIds;
  await acted({
    ...command('LinkCases', {
      caseIds: privateIds,
      relation: 'SAME_INCIDENT',
      reason: 'Separate reports of one incident',
    }),
    targetId: primary,
  });
  const current = await desk(primary);
  assert.deepEqual(current.relatedCaseIds, [other]);
  assert.deepEqual(current.deskActions.referralAuthorities, specialist.referralAuthorities);
  await acted({
    ...command('ReferToExternalAuthority', {
      caseId: primary,
      expectedCaseRevision: current.caseRevision,
      authorityName: specialist.referralAuthorities[0],
      affectedScope: scope,
      reason: 'Assigned to specialist',
      evidenceRefs: refs,
    }),
    targetId: primary,
  });
  const handoff = await desk(primary);
  assert.equal(handoff.deskActions.canCloseAfterReferral, true);
  await acted({
    ...command('CloseProcedureCase', {
      caseId: primary,
      expectedCaseRevision: handoff.caseRevision,
      closure: 'REFERRED',
      decisionId: null,
      noticeIds: [],
      applicationBarrierId: null,
      reason: 'Local filing transferred.',
      handover: { ...closure.handover, referralId: handoff.referral.referralId, outstandingObligations: [] },
    }),
    targetId: primary,
  });
  assert.equal((await desk(primary)).closureRecord.closure, 'REFERRED');
  assert.equal((await desk(other)).lifecycle, 'ROUTED');
  saveGrants({ ...official, caseIds: [appealId] });
  assert.deepEqual((await desk(appealId)).deskActions.routePolicyIds, []);
  assert.equal((await desk(appealId)).deskActions.appealReview, undefined);
  const reviewer = { ...official, caseIds: [appealId, caseId] };
  saveGrants(reviewer);
  const assignedAppeal = await desk(appealId);
  assert.deepEqual(assignedAppeal.deskActions.routePolicyIds, [policy.policyId]);
  assert.equal(assignedAppeal.deskActions.appealReview.ordinaryAppealAllowed, false);
  assert.equal(assignedAppeal.deskActions.appealReview.correctionAuthority, null);
  assert.equal(assignedAppeal.deskActions.appealReview.automaticStay, 'NONE');
  assert.deepEqual(assignedAppeal.deskActions.appealReview.finalityRuleRefs, [finalityRule]);
  assert.equal(assignedAppeal.deskActions.appealReview.issuedManifestDigest, digest(manifest));
  const routeAppeal = (changed = {}) => ({
    ...command('RouteCase', {
      caseId: appealId,
      expectedCaseRevision: '1',
      policyId: policy.policyId,
      bodyId: null,
      routeReason: 'Refer the original filing to the designated admissibility authority.',
      admissibility: 'UNDECIDED',
      ...changed,
    }),
    targetId: appealId,
  });
  assert.equal((await send(routeAppeal({ policyId: individual.policyId }))).body.code, 'APPEAL_JURISDICTION_MISMATCH');
  assert.equal(
    (await send(routeAppeal({ admissibility: 'ADMISSIBLE' }))).body.code,
    'APPEAL_ADMISSIBILITY_REVIEW_REQUIRED',
  );
  saveGrants({ ...reviewer, personId: delegate.personId });
  assert.equal((await send(routeAppeal())).body.code, 'MANDATE_REQUIRED');
  saveGrants(reviewer);
  const routedAppeal = routeAppeal();
  await acted(routedAppeal);
  assert.equal((await send(routedAppeal)).body.replayed, true);
  const examined = await desk(appealId);
  assert.equal(examined.admissibility, 'UNDECIDED');
  assert.equal(examined.receiptNumber, appeal.receiptNumber);
  assert.equal(examined.appealedDecisionId, decision.decisionId);
  assert.deepEqual(examined.deskActions.appealReview, assignedAppeal.deskActions.appealReview);
  assert.deepEqual(await read({ kind: 'decisions', id: decision.decisionId }), decision);
  const originalBeforeRuling = await read(caseRef);
  const appealChair = { ...reviewer, personId: appealPanel[0].personId };
  saveGrants(appealChair);
  const appealAct = actOn(appealId);
  const appealCut = await read(
    await appealAct('FreezeCaseRecord', {
      scope,
      caseId: appealId,
      expectedCaseRevision: examined.caseRevision,
      evidenceIds: [],
      partySubmissionIds: [],
    }),
  );
  const finality = buildProposal(appealId, examined, appealCut, policy, updated);
  const finalEffect = {
    effectId: randomUUID(),
    target: finality.affectedTargets[0],
    kind: 'SET_ADMISSIBILITY',
    payload: { caseId: appealId, status: 'INADMISSIBLE', deadlineDispositionId: null },
  };
  finality.findings = 'The filing challenges the original decision through the ordinary appeal procedure.';
  finality.reasoning = 'The provision in force when the original decision was issued excludes an ordinary appeal.';
  finality.ruleRefs = [finalityRule];
  for (const changes of [
    { effects: finality.effects },
    { reasoning: ' ' },
    { ruleRefs: [doc] },
    { effects: [{ ...finalEffect, payload: { ...finalEffect.payload, status: 'ADMISSIBLE' } }] },
    { effects: [{ ...finalEffect, payload: { ...finalEffect.payload, caseId } }] },
    { effects: [{ ...finalEffect, payload: { ...finalEffect.payload, deadlineDispositionId: randomUUID() } }] },
  ]) {
    const invalid = { ...finality, effects: [finalEffect], ...changes };
    seal(invalid, 'proposalDigest');
    assert.equal(
      (await send({ ...command('DraftDecision', { proposal: invalid }), targetId: appealId })).body.code,
      'EFFECT_UNAVAILABLE',
    );
  }
  finality.effects = [finalEffect];
  seal(finality, 'proposalDigest');
  await appealAct('DraftDecision', { proposal: finality });
  const { decision: ruling } = await issuePanelRuling({
    ...panelTools,
    caseId: appealId,
    routed: examined,
    cut: appealCut,
    proposal: finality,
    members: appealPanel,
    official: appealChair,
    previousAuthority: decision.authority,
  });
  assert.equal((await desk(appealId)).admissibility, 'UNDECIDED');
  assert.equal((await read({ kind: 'decision-status', id: ruling.decisionId })).noticeState, 'PENDING');
  saveGrants(reviewer);
  await applyAndServe(appealId, ruling, examined, reviewer);
  const adjudicated = await desk(appealId);
  assert.equal(adjudicated.admissibility, 'INADMISSIBLE');
  assert.equal(adjudicated.receiptNumber, appeal.receiptNumber);
  assert.equal(adjudicated.appealedDecisionId, decision.decisionId);
  assert.equal(adjudicated.decisionHeadId, ruling.decisionId);
  assert.deepEqual(await read(caseRef), originalBeforeRuling);
  assert.deepEqual(await read({ kind: 'decisions', id: decision.decisionId }), decision);
  const nextCaseId = randomUUID(),
    nextAppealId = randomUUID();
  saveGrants({ ...grant, permission: 'case-clerk' });
  const nextOriginal = await actOn(nextCaseId)('RecordCaseReceipt', {
    ...example('RecordCaseReceipt'),
    caseId: nextCaseId,
    caseKind: individual.decisionKind,
    scope,
    evidenceRefs: refs,
  });
  saveGrants({ ...official, caseIds: [nextCaseId, nextAppealId] });
  const nextAct = actOn(nextCaseId);
  const nextCase = await read(
    await nextAct('RouteCase', {
      ...example('RouteCase'),
      caseId: nextCaseId,
      policyId: individual.policyId,
      bodyId: null,
      expectedCaseRevision: '1',
      admissibility: 'ADMISSIBLE',
    }),
  );
  const nextCut = await read(
    await nextAct('FreezeCaseRecord', {
      scope,
      caseId: nextCaseId,
      expectedCaseRevision: nextCase.caseRevision,
      evidenceIds: [],
      partySubmissionIds: [],
    }),
  );
  const nextDraft = await draft(nextCaseId, nextCase, nextCut, individual, undefined, updated);
  const nextDecision = await read(
    await nextAct('IssueDecision', {
      ...firstIssue.payload,
      proposalId: nextDraft.proposalId,
      proposalDigest: nextDraft.proposalDigest,
      expectedCaseRevision: nextCase.caseRevision,
    }),
  );
  saveGrants({ ...grant, permission: 'case-clerk' });
  await actOn(nextAppealId)('RecordAppealReceipt', {
    ...appealCommand.payload,
    caseId: nextAppealId,
    targetDecisionId: nextDecision.decisionId,
    grounds: 'Request ordinary review under the current edition.',
  });
  saveGrants({ ...official, caseIds: [nextCaseId, nextAppealId] });
  const nextRoute = await desk(nextAppealId);
  assert.equal(nextRoute.deskActions.appealReview.ordinaryAppealAllowed, true);
  assert.deepEqual(nextRoute.deskActions.routePolicyIds, [individual.policyId]);
  assert.equal(nextRoute.deskActions.appealReview.issuedManifestDigest, digest(updated));
  const acceptedForReview = await read(
    await actOn(nextAppealId)('RouteCase', {
      ...routedAppeal.payload,
      caseId: nextAppealId,
      policyId: individual.policyId,
    }),
  );
  assert.equal(
    (
      await send({
        ...command('FreezeCaseRecord', {
          caseId: nextAppealId,
          scope,
          expectedCaseRevision: acceptedForReview.caseRevision,
          evidenceIds: [],
          partySubmissionIds: [],
        }),
        targetId: nextAppealId,
      })
    ).body.code,
    'APPEAL_ADMISSIBILITY_REVIEW_REQUIRED',
  );
  assert.equal(acceptedForReview.admissibility, 'UNDECIDED');
  assert.equal(acceptedForReview.receiptNumber, nextRoute.receiptNumber);
  assert.equal((await read(nextOriginal)).decisionHeadId, nextDecision.decisionId);
  await verifyFinalsRemedy({
    procedure: finalsProcedure,
    original: finalsOriginal,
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
  });
  return {
    caseId: primary,
    transferredCaseId: caseId,
    official: { ...official, caseIds: [primary] },
    decisions: [firstDecision, nextDecision],
    receivedNotice,
    specialist,
    buildProposal,
    applyAndServe,
    originalManifest: manifest,
    originalEditionConfirmedAt,
    meetingContext: {
      register,
      registrar,
      appointment,
      manifest: updated,
      bundle: newBundle,
      routingPolicy: individual,
    },
  };
}
