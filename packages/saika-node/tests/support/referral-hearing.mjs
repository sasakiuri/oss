// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { verifyManualOutcome } from './manual-outcome.mjs';
import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';

const example = (operation) => structuredClone(fixtures.find((item) => item.operation === operation).value.payload);
function seal(record, field) {
  const { [field]: ignored, ...fields } = record;
  record[field] = digest(fields);
}

export async function verifyReferralHearing({ call, command, send, grant, saveGrants, approve, refs, config }) {
  const { workspaceId, meetId, nodeId, ownerEpoch } = config;
  const scope = { meetId, coverage: 'MEET', cellIds: [], eventIds: [], roundIds: [], attemptIds: [] };
  const caseId = randomUUID(),
    authorityId = randomUUID();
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
  const actOn = (targetId) => (op, payload) => acted({ ...command(op, payload), targetId });
  const act = actOn(caseId);
  const registrar = { ...grant, permission: 'authority-registrar' };
  const register = async (op, payload, targetId, extra = {}) => {
    approve({
      workspaceId,
      meetId,
      principalId: grant.principalId,
      authorityId,
      operation: op,
      payloadDigest: digest(payload),
      validFrom: grant.validFrom,
      validUntil: grant.validUntil,
      verifiedByPersonId: randomUUID(),
      verificationMethod: 'Synthetic appointment and adoption check',
      evidenceRefs: refs,
      ...extra,
    });
    return acted({ ...command(op, payload), targetId });
  };
  const { manifest } = example('ConfirmRuleManifest');
  const { policy } = example('RegisterAuthorityPolicy');
  const { appointment } = example('RegisterOfficialAppointment');
  const { bundle } = example('RegisterProcedureBundle');
  const doc = { ...policy.ruleRefs[0], documentDigest: refs[0].digest, verification: 'EVENT_ADOPTED' };
  saveGrants(registrar);
  Object.assign(appointment, {
    scope,
    validFrom: grant.validFrom,
    validUntil: grant.validUntil,
    appointingAuthorityId: authorityId,
    basis: [doc],
    instrumentRefs: refs,
    eligibleFunctions: [
      'ConfirmRuleManifest',
      'RouteCase',
      'LinkCases',
      'FreezeCaseRecord',
      'ConstitutePanel',
      'DraftDecision',
      'OpenDeliberation',
      'RecordBallot',
      'CloseBallot',
      'IssueDecision',
      'RecordDecisionNotice',
      'RecordDecisionApplication',
      'ConfirmDecisionApplication',
      'ReferToExternalAuthority',
      'CloseProcedureCase',
    ],
  });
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
  Object.assign(policy, {
    scope,
    decisionKind: 'GENERAL_PROTEST',
    method: 'PANEL',
    minimumDistinctMembers: 2,
    quorumRequired: 2,
    requiredSeats: [{ role: appointment.role, count: 1 }],
    authorityRoles: [appointment.role],
    ruleRefs: [doc],
    ballotReplacement: 'BEFORE_CLOSE',
    outstandingBallots: 'REQUIRE_ALL_PRESENT',
    permittedEffectKinds: ['REFERRAL_ONLY'],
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
  Object.assign(bundle, {
    scope,
    deadlinePolicies: [],
    publicationPolicies: [],
    noticePolicies: [
      {
        policyId: policy.noticePolicyId,
        purpose: 'DECISION_SERVICE',
        allowedChannels: ['PERSONAL_DELIVERY'],
        recipientSources: ['REPORTER'],
        deadlinePolicyId: null,
        ruleRefs: [doc],
      },
    ],
    appealPolicies: [
      {
        policyId: policy.appealPolicyId,
        scope,
        ordinaryAppealAllowed: false,
        standing: ['ATHLETE'],
        admissibilityAuthorityPolicyId: policy.policyId,
        meritsAuthorityPolicyId: null,
        deadlinePolicyId: null,
        automaticStay: 'NONE',
        stayScopePolicyId: null,
        correctionAuthorityPolicyId: null,
        finalityRuleRefs: [doc],
        feePolicyRef: null,
      },
    ],
  });
  seal(bundle, 'bundleDigest');
  await register('RegisterProcedureBundle', { bundle, authorityEvidence: refs }, bundle.bundleId);
  Object.assign(manifest, {
    scope,
    jurisdiction: 'LOCAL_NON_OFFICIAL',
    revision: '1',
    activation: 'VERIFIED_FOR_EVENT',
    documents: [doc],
    adoptionEvidence: [
      {
        documentId: doc.documentId,
        printing: 'One',
        effectiveDate: grant.validFrom.slice(0, 10),
        adoptionReference: 'Synthetic meet resolution',
        corrigenda: 'None',
        variations: 'None',
        participantCategory: 'All participants',
      },
    ],
    authorityPolicyPins: [individual, policy]
      .map((p) => ({
        policyId: p.policyId,
        policyRevision: p.policyRevision,
        policyDigest: digest(p),
      }))
      .sort((a, b) => a.policyId.localeCompare(b.policyId)),
    procedureBundleDigest: bundle.bundleDigest,
    calculationBundleDigest: refs[0].digest,
    verifiedByAppointmentIds: [appointment.appointmentId],
  });
  await register('ConfirmRuleManifest', { manifest, expectedManifestRevision: '0' }, manifest.manifestId, {
    verifierAttestations: [
      {
        appointmentId: appointment.appointmentId,
        personId: appointment.personId,
        generation: appointment.generation,
        evidenceRefs: refs,
      },
    ],
  });
  async function draft(caseId, routed, cut, policy, manualOutcome, edition = manifest) {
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
    if (manualOutcome)
      proposal.effects = [{ effectId: randomUUID(), target, kind: 'MANUAL_OUTCOME_ONLY', payload: manualOutcome }];
    seal(proposal, 'proposalDigest');
    await actOn(caseId)('DraftDecision', { proposal });
    return proposal;
  }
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
  const firstDecisionRef = await acted(firstIssue);
  const firstDecision = await read(firstDecisionRef);
  assert.equal((await read(individualReviewRef)).state, 'CASE_DECIDED');
  assert.deepEqual(firstDecision.decidedByPersonIds, [official.personId]);
  assert.deepEqual(firstDecision.authority.ballotIds, []);
  await applyAndServe(firstId, firstDecision, firstCase);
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
  const { snapshot } = example('ConstitutePanel');
  Object.assign(snapshot, {
    caseId,
    procedurePolicyId: policy.policyId,
    memberAppointmentIds: [appointment.appointmentId, secondMember.appointmentId],
    presentPersonIds: [appointment.personId, secondMember.personId],
    chairPersonId: appointment.personId,
    conflictReviewedPersonIds: [appointment.personId, secondMember.personId],
    evidenceCutDigest: cut.cutDigest,
    policyRevision: policy.policyRevision,
    appointmentGenerations: [appointment, secondMember].map(({ appointmentId, generation }) => ({
      appointmentId,
      generation,
    })),
  });
  seal(snapshot, 'panelDigest');
  await act('ConstitutePanel', { snapshot, constitutionEvidence: refs });
  const proposal = await draft(caseId, routed, cut, policy);
  await act('OpenDeliberation', {
    caseId,
    panelId: snapshot.panelId,
    authorityPolicyId: policy.policyId,
    evidenceCutDigest: cut.cutDigest,
    proposalId: proposal.proposalId,
  });
  const ballot = {
    ...example('RecordBallot').ballot,
    panelId: snapshot.panelId,
    panelRevision: snapshot.panelRevision,
    decisionProposalDigest: proposal.proposalDigest,
    evidenceCutDigest: cut.cutDigest,
    choice: 'NO',
  };
  await act('RecordBallot', { ballot });
  const yes = { ...ballot, ballotId: randomUUID(), choice: 'YES', replacesBallotId: ballot.ballotId };
  await act('RecordBallot', { ballot: yes });
  saveGrants({ ...official, principalId: randomUUID(), personId: secondMember.personId, caseIds: [caseId] });
  const secondVote = { ...ballot, ballotId: randomUUID(), choice: 'YES' };
  await act('RecordBallot', { ballot: secondVote });
  saveGrants(official);
  const closing = {
    ...example('CloseBallot'),
    proposalId: proposal.proposalId,
    panelId: snapshot.panelId,
    panelRevision: snapshot.panelRevision,
    proposalDigest: proposal.proposalDigest,
    evidenceCutDigest: cut.cutDigest,
    expectedBallotRevision: '3',
  };
  const ballotCut = await read(await act('CloseBallot', closing));
  assert.deepEqual(ballotCut.ballots.map((b) => b.ballotId).sort(), [yes.ballotId, secondVote.ballotId].sort());
  assert.equal(
    (
      await send({
        ...command('RecordBallot', { ballot: { ...yes, ballotId: randomUUID(), replacesBallotId: yes.ballotId } }),
        targetId: caseId,
      })
    ).status,
    409,
  );
  const issue = command('IssueDecision', {
    proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest,
    expectedCaseRevision: routed.caseRevision,
    expectedDecisionHeadId: null,
    authority: {
      policyId: policy.policyId,
      policyRevision: policy.policyRevision,
      appointmentIds: snapshot.memberAppointmentIds,
      panelSnapshotId: snapshot.panelId,
      ballotIds: [yes.ballotId, secondVote.ballotId],
      ballotCutId: ballotCut.cutId,
      ballotCutDigest: ballotCut.cutDigest,
      castingVoteId: null,
      consultationIds: [],
      externalVerificationId: null,
    },
  });
  issue.targetId = caseId;
  const reusedAuthority = await send({
    ...issue,
    commandId: randomUUID(),
    payload: { ...issue.payload, authority: firstDecision.authority },
  });
  assert.equal(reusedAuthority.body.code, 'AUTHORITY_CUT_INVALID');
  const decision = await read(await acted(issue));
  assert.deepEqual(decision.decidedByPersonIds.toSorted(), [appointment.personId, secondMember.personId].toSorted());
  assert.equal(decision.authority.ballotCutDigest, ballotCut.cutDigest);
  const proofDigest = await applyAndServe(caseId, decision, routed);
  assert.deepEqual(await read(firstDecisionRef), firstDecision);
  async function applyAndServe(caseId, decision, routed) {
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
    saveGrants({ ...official, referralOwner: { nodeId, epoch: ownerEpoch } });
    const applied = await acted(recordReferral);
    assert.deepEqual(await read(applied), receipt);
    const statusRef = { kind: 'decision-status', id: decision.decisionId };
    assert.equal((await read(statusRef)).effectStatus, 'PENDING');
    saveGrants(official);
    await act('ConfirmDecisionApplication', {
      decisionId: decision.decisionId,
      decisionRevision: decision.decisionRevision,
      targetSetDigest: receipt.targetSetDigest,
      receiptIds: [applied.id],
    });
    assert.equal((await read(statusRef)).effectStatus, 'APPLIED');

    assert.equal((await read({ kind: 'cases', id: caseId })).decisionHeadId, decision.decisionId);
    return serveDecision(caseId, decision, routed, official);
  }
  async function serveDecision(caseId, decision, routed, assignee) {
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
    Object.assign(serviceNotice, {
      caseId,
      noticeId: randomUUID(),
      decisionId: decision.decisionId,
      servedContentDigest,
      recipientRefs: [recipient],
      channel: 'PERSONAL_DELIVERY',
      fact: {
        occurredAt: decision.issuedAt.occurredAt,
        recordedAt: decision.issuedAt.recordedAt,
        uncertaintyMs: null,
        basis: 'OFFICIAL_ATTESTATION',
        evidenceRefs: [{ kind: 'NOTICE_PROOF', digest: proofDigest }],
      },
    });
    Object.assign(serviceNotice.service, {
      event: 'DISPATCHED',
      decisionRevision: decision.decisionRevision,
      decisionDigest: servedContentDigest,
      recordingAppointmentId: appointment.appointmentId,
      appointmentGeneration: appointment.generation,
    });
    const sent = await read(await act('RecordDecisionNotice', { notice: serviceNotice }));
    const decisionStatus = { kind: 'decision-status', id: decision.decisionId };
    assert.equal((await read(decisionStatus)).noticeState, 'PENDING');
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
  saveGrants(registrar);
  const specialist = {
    ...policy,
    policyId: randomUUID(),
    decisionKind: 'SAFEGUARDING_REFERRAL',
    method: 'EXTERNAL_RECORD_ONLY',
    referralAuthorities: ['Independent review office'],
  };
  await register('RegisterAuthorityPolicy', { policy: specialist, approvalEvidence: refs }, specialist.policyId);
  const newBundle = structuredClone(bundle);
  newBundle.bundleId = randomUUID();
  Object.assign(newBundle.appealPolicies[0], {
    ordinaryAppealAllowed: true,
    meritsAuthorityPolicyId: individual.policyId,
    admissibilityAuthorityPolicyId: individual.policyId,
  });
  seal(newBundle, 'bundleDigest');
  await register('RegisterProcedureBundle', { bundle: newBundle, authorityEvidence: refs }, newBundle.bundleId);
  const updated = {
    ...manifest,
    revision: '2',
    procedureBundleDigest: newBundle.bundleDigest,
    authorityPolicyPins: [
      ...manifest.authorityPolicyPins,
      { policyId: specialist.policyId, policyRevision: specialist.policyRevision, policyDigest: digest(specialist) },
    ].sort((a, b) => a.policyId.localeCompare(b.policyId)),
  };
  await register('ConfirmRuleManifest', { manifest: updated, expectedManifestRevision: '1' }, updated.manifestId, {
    verifierAttestations: [
      {
        appointmentId: appointment.appointmentId,
        personId: appointment.personId,
        generation: appointment.generation,
        evidenceRefs: refs,
      },
    ],
  });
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
  const desk = async (id) => {
    const reply = await call('GET', '/resources/cases/' + id + '?deskActions=1');
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body;
  };
  for (const id of privateIds) {
    assert.deepEqual((await desk(id)).deskActions.routePolicyIds, [specialist.policyId]);
    await acted({
      ...command('RouteCase', {
        caseId: id,
        expectedCaseRevision: '1',
        policyId: specialist.policyId,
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
  assert.deepEqual(assignedAppeal.deskActions.appealReview.finalityRuleRefs, [doc]);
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
  const routedAppeal = routeAppeal();
  await acted(routedAppeal);
  assert.equal((await send(routedAppeal)).body.replayed, true);
  const examined = await desk(appealId);
  assert.equal(examined.admissibility, 'UNDECIDED');
  assert.equal(examined.receiptNumber, appeal.receiptNumber);
  assert.equal(examined.appealedDecisionId, decision.decisionId);
  assert.deepEqual(examined.deskActions.appealReview, assignedAppeal.deskActions.appealReview);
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
  assert.equal(acceptedForReview.admissibility, 'UNDECIDED');
  assert.equal(acceptedForReview.receiptNumber, nextRoute.receiptNumber);
  assert.equal((await read(nextOriginal)).decisionHeadId, nextDecision.decisionId);
  return { caseId: primary, official: { ...official, caseIds: [primary] } };
}
