// SPDX-License-Identifier: Apache-2.0
// Appeal remand: an admitted appeal is handed to the merits panel, which remits the case for a rehearing.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { example, seal } from './support/procedure-fixtures.mjs';
import { alterRecord, procedureOffice } from './support/procedure-office.mjs';

/**
 * A meet whose ordinary appeal from an individual ruling is admitted by an examiner and decided on the merits by
 * a panel that may remit to a rehearing panel. The original ruling is issued and its appeal is filed with the
 * appellant's standing paper and the paper a remand order relies on.
 */
function remandOffice(t, { excludeAppealDecisionMakers = true } = {}) {
  const office = procedureOffice(t);
  const [judge, examiner, first, second, third, fourth] = Array.from({ length: 6 }, () => office.appoint());
  const panel = { method: 'PANEL', minimumDistinctMembers: 2, quorumRequired: 2, requiredSeats: [] };
  const remandClause = office.clause('Remand for rehearing');
  const remedyId = randomUUID();
  const decider = office.policy({ appealPolicyId: remedyId });
  const admission = office.policy({ decisionKind: 'APPEAL', permittedEffectKinds: ['SET_ADMISSIBILITY'] });
  const merits = office.policy({
    ...panel,
    decisionKind: 'APPEAL',
    permittedEffectKinds: ['SET_APPEAL_DISPOSITION'],
    ruleRefs: [office.doc, remandClause],
  });
  const rehearing = office.policy({ ...panel, permittedEffectKinds: ['MANUAL_OUTCOME_ONLY'] });
  office.adopt([decider, admission, merits, rehearing], {
    appealPolicies: [
      office.appealPolicy(),
      office.appealPolicy({
        policyId: remedyId,
        ordinaryAppealAllowed: true,
        admissibilityAuthorityPolicyId: admission.policyId,
        meritsAuthorityPolicyId: merits.policyId,
        remandRule: {
          rehearingPolicyId: rehearing.policyId,
          ruleRef: remandClause,
          excludeOriginalDecisionMakers: true,
          excludeAppealDecisionMakers,
        },
      }),
    ],
  });
  const originalId = office.file();
  const appealId = randomUUID(),
    rehearingId = randomUUID();
  const caseIds = [originalId, appealId, rehearingId];
  const actor = (appointment, terms = {}) => office.official(appointment, caseIds, terms);
  const { decision: original } = office.decide(actor(judge), judge, originalId, decider);
  const standing = office.upload(),
    remandPaper = office.upload();
  office.fileAppeal(original.decisionId, {
    caseId: appealId,
    evidenceRefs: [
      { kind: 'DOCUMENT', digest: standing },
      { kind: 'DOCUMENT', digest: remandPaper },
    ],
  });
  return {
    office,
    actor,
    judge,
    examiner,
    members: [first, second],
    others: [third, fourth],
    decider,
    admission,
    merits,
    rehearing,
    remandClause,
    original,
    originalId,
    appealId,
    rehearingId,
    standing,
    remandPaper,
  };
}

/** The receipt that applies a local procedure effect, which advances the case by one revision. */
function localReceipt(office, decision) {
  const [effect] = decision.proposal.effects;
  return office.applicationReceipt(decision, effect, {
    resultingRevision: String(BigInt(decision.proposal.expectedCaseRevision) + 2n),
    evidenceRefs: [],
  });
}

/** The examiner admits the appeal on the frozen standing paper. */
function issueAdmission(world) {
  const { office, examiner, appealId, admission, standing } = world;
  const official = world.actor(examiner);
  const appellant = office.caseOf(appealId).reportedByRef;
  return office.decide(official, examiner, appealId, admission, {
    route: { admissibility: 'UNDECIDED' },
    effects: (target) => [
      {
        effectId: randomUUID(),
        kind: 'SET_ADMISSIBILITY',
        target,
        payload: {
          caseId: appealId,
          status: 'ADMISSIBLE',
          deadlineDispositionId: null,
          admissionReview: {
            appellantRef: appellant,
            standingCategory: 'ATHLETE',
            standingEvidenceDigest: standing,
            deadlinePolicyId: null,
            deadlineEvidenceDigest: null,
            feePolicyId: null,
            feeEvidenceDigest: null,
          },
        },
      },
    ],
  }).decision;
}

/** Applies, confirms and serves the admission, which releases it. */
function releaseAdmission(world, admitted) {
  const { office, examiner, appealId } = world;
  const owner = world.actor(examiner, { admissibilityOwner: office.owner });
  const applied = office.submit(
    owner,
    'RecordDecisionApplication',
    { receipt: localReceipt(office, admitted) },
    appealId,
  );
  office.confirm(owner, admitted, [applied.id]);
  office.serve(owner, examiner, admitted);
}

/** An admitted appeal routed to the merits panel. */
function handOff(world) {
  const admitted = issueAdmission(world);
  releaseAdmission(world, admitted);
  world.office.route(world.actor(world.members[0]), world.appealId, world.merits.policyId);
  return admitted;
}

/** A SET_APPEAL_DISPOSITION effect on the appeal case, by default remitting to the reserved rehearing case. */
function dispositionEffect(world, target, payload = {}, remand = {}) {
  return {
    effectId: randomUUID(),
    kind: 'SET_APPEAL_DISPOSITION',
    target,
    payload: {
      appealCaseId: world.appealId,
      targetDecisionId: world.original.decisionId,
      disposition: 'REMIT',
      remand: {
        rehearingCaseId: world.rehearingId,
        scope: world.office.scope,
        unresolvedIssues: ['Rehear the filed evidence on the disputed result.'],
        evidenceDigest: world.remandPaper,
        ...remand,
      },
      ...payload,
    },
  };
}

/** A merits proposal on the frozen appeal case that cites the remand clause. */
function meritsProposal(world, cut, effect = (target) => dispositionEffect(world, target), changes = {}) {
  const { office, appealId, merits, remandClause } = world;
  const target = office.caseTarget(appealId);
  return office.proposal(appealId, cut, merits, {
    ruleRefs: [remandClause],
    affectedTargets: [target],
    effects: [effect(target)],
    ...changes,
  });
}

/**
 * The ConstitutePanel payload for a panel of `members`, all present and reviewed for conflicts, on the cut.
 * @param {ReturnType<typeof remandOffice>} world
 */
function panelSnapshot(world, caseId, cut, deciding, members) {
  const snapshot = {
    caseId,
    panelId: randomUUID(),
    panelRevision: '1',
    policyRevision: deciding.policyRevision,
    procedurePolicyId: deciding.policyId,
    memberAppointmentIds: members.map((a) => a.appointmentId),
    appointmentGenerations: members.map((a) => ({ appointmentId: a.appointmentId, generation: a.generation })),
    presentPersonIds: members.map((a) => a.personId),
    recusedPersonIds: [],
    conflictReviewedPersonIds: members.map((a) => a.personId),
    chairPersonId: members[0].personId,
    evidenceCutDigest: cut.cutDigest,
  };
  return { snapshot: seal(snapshot, 'panelDigest'), constitutionEvidence: world.office.refs };
}

/** Constitutes the panel, opens the deliberation, records a YES ballot of every member and seals the ballots. */
function deliberate(world, proposal, cut, members) {
  const { office, appealId, merits } = world;
  const chair = world.actor(members[0]);
  const constitution = panelSnapshot(world, appealId, cut, merits, members);
  const { snapshot } = constitution;
  office.submit(chair, 'ConstitutePanel', constitution, appealId);
  office.submit(
    chair,
    'OpenDeliberation',
    {
      caseId: appealId,
      panelId: snapshot.panelId,
      authorityPolicyId: merits.policyId,
      evidenceCutDigest: cut.cutDigest,
      proposalId: proposal.proposalId,
    },
    appealId,
  );
  const key = {
    panelId: snapshot.panelId,
    panelRevision: snapshot.panelRevision,
    evidenceCutDigest: cut.cutDigest,
  };
  const ballotIds = members.map((member) => {
    const ballotId = randomUUID();
    const ballot = {
      ballotId,
      ...key,
      decisionProposalDigest: proposal.proposalDigest,
      comment: null,
      replacesBallotId: null,
      choice: 'YES',
    };
    office.submit(world.actor(member), 'RecordBallot', { ballot }, appealId);
    return ballotId;
  });
  const closed = office.submit(
    chair,
    'CloseBallot',
    {
      ...key,
      proposalId: proposal.proposalId,
      proposalDigest: proposal.proposalDigest,
      expectedBallotRevision: String(members.length),
    },
    appealId,
  );
  const ballotCut = office.read(chair, 'ballot-cuts', closed.id);
  return {
    proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest,
    expectedCaseRevision: proposal.expectedCaseRevision,
    expectedDecisionHeadId: null,
    authority: {
      policyId: merits.policyId,
      policyRevision: merits.policyRevision,
      appointmentIds: snapshot.memberAppointmentIds,
      panelSnapshotId: snapshot.panelId,
      ballotIds,
      ballotCutId: ballotCut.cutId,
      ballotCutDigest: ballotCut.cutDigest,
      consultationIds: [],
      externalVerificationId: null,
      castingVoteId: null,
    },
  };
}

/** The merits panel drafts, deliberates and issues the remand. */
function remit(world, cut) {
  const { office, appealId, members } = world;
  const chair = world.actor(members[0]);
  const proposal = office.draft(chair, meritsProposal(world, cut));
  const issued = office.submit(chair, 'IssueDecision', deliberate(world, proposal, cut, members), appealId);
  return office.read(chair, 'decisions', issued.id);
}

/** A rehearing filing for the reserved case. */
function rehearingFiling(world, changes = {}) {
  return {
    ...example('RecordCaseReceipt'),
    caseId: world.rehearingId,
    caseKind: world.rehearing.decisionKind,
    scope: world.office.scope,
    evidenceRefs: world.office.refs,
    ...changes,
  };
}

test('an admitted appeal reaches the merits panel only after its admission is applied and served', (t) => {
  const world = remandOffice(t);
  const { office, examiner, appealId, merits, members } = world;
  const admitted = issueAdmission(world);
  assert.equal(office.caseOf(appealId).admissibility, 'UNDECIDED');
  const official = world.actor(examiner);
  const panelist = world.actor(members[0]);
  const receipt = { receipt: localReceipt(office, admitted) };
  // Without an admissibility owner binding the official has no application capability at all; another binding
  // is not enough either.
  assert.deepEqual(office.refusal(official, 'RecordDecisionApplication', receipt, appealId), {
    status: 503,
    code: 'CAPABILITY_UNAVAILABLE',
  });
  const manualOwner = world.actor(examiner, { manualOutcomeOwner: office.owner });
  assert.deepEqual(office.refusal(manualOwner, 'RecordDecisionApplication', receipt, appealId), {
    status: 403,
    code: 'TARGET_OWNER_MANDATE_REQUIRED',
  });
  const owner = world.actor(examiner, { admissibilityOwner: office.owner });
  const applied = office.submit(owner, 'RecordDecisionApplication', receipt, appealId);
  assert.deepEqual(office.read(owner, 'application-receipts', applied.id), receipt.receipt);
  assert.equal(office.caseOf(appealId).admissibility, 'ADMISSIBLE');
  // A register entry that no longer matches the decision (changed here as a later version to reach the check) is
  // refused as a conflict before the report and the receipt set are checked.
  const restoreEntry = alterRecord(
    office.store.db,
    office.config.workspaceId,
    'admissibility-register',
    admitted.proposal.effects[0].effectId,
    (entry) => ({ ...entry, event: { ...entry.event, decisionRevision: '2' } }),
  );
  const stored = { receipt: { ...receipt.receipt, status: 'STORED' } };
  assert.deepEqual(office.refusal(owner, 'RecordDecisionApplication', stored, appealId), {
    status: 409,
    code: 'ADMISSIBILITY_RECORD_CONFLICT',
  });
  assert.deepEqual(office.refusal(owner, 'ConfirmDecisionApplication', office.confirmPayload(admitted, []), appealId), {
    status: 409,
    code: 'ADMISSIBILITY_RECORD_CONFLICT',
  });
  restoreEntry();
  office.confirm(owner, admitted, [applied.id]);

  // An applied but unserved admission is not released: the merits route is refused and the desk offers none.
  const handoff = {
    caseId: appealId,
    expectedCaseRevision: office.caseOf(appealId).caseRevision,
    policyId: merits.policyId,
    bodyId: null,
    routeReason: 'Hand the admitted appeal to the merits panel.',
    admissibility: 'ADMISSIBLE',
  };
  assert.deepEqual(office.refusal(panelist, 'RouteCase', handoff, appealId), {
    status: 409,
    code: 'APPEAL_MERITS_HANDOFF_REQUIRED',
  });
  assert.equal(office.desk(panelist, appealId).deskActions.appealMeritsHandoff, undefined);

  office.serve(owner, examiner, admitted);
  const offered = office.desk(panelist, appealId).deskActions.appealMeritsHandoff;
  assert.equal(offered.admissionDecisionId, admitted.decisionId);
  assert.equal(offered.policyId, merits.policyId);
  assert.deepEqual(office.refusal(panelist, 'RouteCase', { ...handoff, admissibility: 'UNDECIDED' }, appealId), {
    status: 409,
    code: 'APPEAL_ADMISSIBILITY_REVIEW_REQUIRED',
  });
  office.submit(panelist, 'RouteCase', { ...handoff, policyPin: offered.policyPin }, appealId);
  const routed = office.caseOf(appealId);
  assert.equal(routed.lifecycle, 'ROUTED');
  assert.equal(routed.admissibility, 'ADMISSIBLE');
  assert.equal(routed.decisionHeadId, null);
  assert.equal(routed.appealAdmissionDecisionId, admitted.decisionId);
  assert.equal(office.desk(panelist, appealId).deskActions.appealMeritsHandoff, undefined);
});

test('the merits panel remits only on a frozen remand order and reserves the rehearing case', (t) => {
  const world = remandOffice(t);
  const { office, appealId, members, original } = world;
  handOff(world);
  const chair = world.actor(members[0]);
  const cut = office.freeze(chair, appealId);
  const refused = (effect, changes) => {
    const proposal = meritsProposal(world, cut, effect, changes);
    return office.refusal(chair, 'DraftDecision', { proposal }, appealId);
  };
  const basisRequired = { status: 409, code: 'APPEAL_REMAND_BASIS_REQUIRED' };
  // The merits route accepts a remand and nothing else.
  assert.deepEqual(
    refused((target) => {
      const effect = dispositionEffect(world, target, { disposition: 'UPHOLD' });
      delete effect.payload.remand;
      return effect;
    }),
    basisRequired,
  );
  assert.deepEqual(
    refused((target) => dispositionEffect(world, target, {}, { rehearingCaseId: appealId })),
    basisRequired,
  );
  assert.deepEqual(
    refused((target) => dispositionEffect(world, target, {}, { rehearingCaseId: world.originalId })),
    basisRequired,
  );
  assert.deepEqual(
    refused((target) => dispositionEffect(world, target, {}, { evidenceDigest: office.upload() })),
    basisRequired,
  );
  assert.deepEqual(
    refused((target) => dispositionEffect(world, target, { targetDecisionId: randomUUID() })),
    basisRequired,
  );
  assert.deepEqual(refused(undefined, { ruleRefs: [office.doc] }), basisRequired);

  // A rehearing case ID already in use is found when the remand is issued.
  const inUse = office.file();
  const taken = office.draft(
    chair,
    meritsProposal(world, cut, (target) => dispositionEffect(world, target, {}, { rehearingCaseId: inUse })),
  );
  assert.deepEqual(office.refusal(chair, 'IssueDecision', deliberate(world, taken, cut, members), appealId), {
    status: 409,
    code: 'REMAND_CASE_ID_IN_USE',
  });

  const decision = remit(world, cut);
  assert.deepEqual(decision.decidedByPersonIds.sort(), members.map((m) => m.personId).sort());
  assert.equal(decision.appealReview.decisionId, original.decisionId);
  assert.equal(office.caseOf(appealId).decisionHeadId, decision.decisionId);
  assert.equal(office.read(chair, 'decision-status', decision.decisionId).effectStatus, 'PENDING');

  // The reserved case can only be filed for this order, and only once the order is released.
  const clerk = office.clerk;
  const rehearingId = world.rehearingId;
  assert.deepEqual(office.refusal(clerk, 'RecordCaseReceipt', rehearingFiling(world), rehearingId), {
    status: 409,
    code: 'REMAND_FILING_MISMATCH',
  });
  assert.deepEqual(
    office.refusal(
      clerk,
      'RecordCaseReceipt',
      rehearingFiling(world, { remandDecisionId: decision.decisionId, caseKind: 'SCORE_PROTEST' }),
      rehearingId,
    ),
    { status: 409, code: 'REMAND_FILING_MISMATCH' },
  );
  assert.deepEqual(
    office.refusal(clerk, 'RecordCaseReceipt', rehearingFiling(world, { remandDecisionId: randomUUID() }), rehearingId),
    { status: 409, code: 'REMAND_FILING_MISMATCH' },
  );
  assert.deepEqual(
    office.refusal(
      clerk,
      'RecordCaseReceipt',
      rehearingFiling(world, { remandDecisionId: decision.decisionId }),
      rehearingId,
    ),
    { status: 409, code: 'REMAND_RELEASE_REQUIRED' },
  );
  // Another case cannot claim a remand order.
  assert.deepEqual(
    office.refusal(
      clerk,
      'RecordCaseReceipt',
      rehearingFiling(world, { caseId: randomUUID(), remandDecisionId: decision.decisionId }),
      randomUUID(),
    ),
    { status: 409, code: 'REMAND_FILING_MISMATCH' },
  );
});

test('the remand owner applies the order, the served appeal closes and the rehearing excludes its makers', (t) => {
  const world = remandOffice(t);
  const { office, appealId, members, others, judge, rehearingId } = world;
  const admitted = handOff(world);
  const chair = world.actor(members[0]);
  const decision = remit(world, office.freeze(chair, appealId));
  const issued = office.caseOf(appealId);

  const receipt = { receipt: localReceipt(office, decision) };
  const otherOwner = world.actor(members[0], { admissibilityOwner: office.owner });
  assert.deepEqual(office.refusal(otherOwner, 'RecordDecisionApplication', receipt, appealId), {
    status: 403,
    code: 'TARGET_OWNER_MANDATE_REQUIRED',
  });
  const owner = world.actor(members[0], { appealDispositionOwner: office.owner });
  assert.deepEqual(
    office.refusal(
      owner,
      'RecordDecisionApplication',
      { receipt: { ...receipt.receipt, resultingRevision: issued.caseRevision } },
      appealId,
    ),
    { status: 409, code: 'APPLICATION_RECEIPT_MISMATCH' },
  );
  const applied = office.submit(owner, 'RecordDecisionApplication', receipt, appealId);
  assert.deepEqual(office.submit(owner, 'RecordDecisionApplication', receipt, appealId), applied);
  // A remand register entry that no longer matches the decision (changed here as a later version to reach the check)
  // is refused with the referral register's conflict code, before the report is checked.
  const restoreEntry = alterRecord(
    office.store.db,
    office.config.workspaceId,
    'remand-register',
    decision.proposal.effects[0].effectId,
    (entry) => ({ ...entry, event: { ...entry.event, decisionRevision: '2' } }),
  );
  const stored = { receipt: { ...receipt.receipt, status: 'STORED' } };
  assert.deepEqual(office.refusal(owner, 'RecordDecisionApplication', stored, appealId), {
    status: 409,
    code: 'REFERRAL_ID_CONFLICT',
  });
  restoreEntry();
  // Applying the remand advances the appeal case by one revision.
  const remitted = office.caseOf(appealId);
  assert.equal(remitted.caseRevision, String(BigInt(issued.caseRevision) + 1n));
  assert.equal(remitted.lifecycle, 'DECIDED');
  assert.equal(remitted.appealAdmissionDecisionId, admitted.decisionId);
  assert.deepEqual(
    office.refusal(owner, 'ConfirmDecisionApplication', office.confirmPayload(decision, [randomUUID()]), appealId),
    { status: 409, code: 'APPLICATION_RECEIPT_SET_MISMATCH' },
  );
  office.confirm(owner, decision, [applied.id]);
  const status = office.read(owner, 'decision-status', decision.decisionId);
  assert.equal(status.effectStatus, 'APPLIED');
  assert.deepEqual(status.pendingTargetIds, []);
  office.serve(owner, members[0], decision);
  assert.equal(office.read(owner, 'decision-status', decision.decisionId).noticeState, 'RECIPIENTS_CONFIRMED');

  // The served and applied remand closes the appeal case at the revision its application recorded.
  const desk = office.desk(owner, appealId).deskActions;
  assert.equal(desk.decisionEffectStatus, 'APPLIED');
  assert.equal(desk.noticeState, 'RECIPIENTS_CONFIRMED');
  assert.equal(desk.canCloseResolved, true);
  assert.equal(desk.applicationBarrierId, decision.decisionId);
  office.submit(owner, 'CloseProcedureCase', office.closePayload(owner, appealId), appealId);
  const closed = office.caseOf(appealId);
  assert.equal(closed.lifecycle, 'CLOSED');
  assert.equal(closed.closureRecord.closure, 'RESOLVED');
  assert.deepEqual(closed.closureRecord.applicationReceiptIds, [applied.id]);

  // The released order admits the rehearing filing, routed only to the reserved rehearing policy.
  office.submit(
    office.clerk,
    'RecordCaseReceipt',
    rehearingFiling(world, { remandDecisionId: decision.decisionId }),
    rehearingId,
  );
  const rehearingChair = world.actor(others[0]);
  assert.deepEqual(
    office.refusal(
      rehearingChair,
      'RouteCase',
      {
        caseId: rehearingId,
        expectedCaseRevision: '1',
        policyId: world.decider.policyId,
        bodyId: null,
        routeReason: 'Rehear the remitted case.',
        admissibility: 'ADMISSIBLE',
      },
      rehearingId,
    ),
    { status: 409, code: 'REMAND_HEARING_AUTHORITY_REQUIRED' },
  );
  office.route(rehearingChair, rehearingId, world.rehearing.policyId);
  const cut = office.freeze(rehearingChair, rehearingId);
  // The original decision maker and the appeal panel are excluded unless recused.
  for (const excluded of [judge, members[1]]) {
    const constitution = panelSnapshot(world, rehearingId, cut, world.rehearing, [others[0], excluded]);
    assert.deepEqual(office.refusal(rehearingChair, 'ConstitutePanel', constitution, rehearingId), {
      status: 409,
      code: 'REMAND_PANEL_CONFLICT',
    });
  }
  const constitution = panelSnapshot(world, rehearingId, cut, world.rehearing, others);
  const panel = office.submit(rehearingChair, 'ConstitutePanel', constitution, rehearingId);
  assert.deepEqual(office.read(rehearingChair, 'panels', panel.id), constitution.snapshot);
});

test('a remand rule that keeps the appeal panel lets one of its members rehear the case', (t) => {
  const world = remandOffice(t, { excludeAppealDecisionMakers: false });
  const { office, appealId, members, others, judge, rehearingId } = world;
  handOff(world);
  const owner = world.actor(members[0], { appealDispositionOwner: office.owner });
  const decision = remit(world, office.freeze(owner, appealId));
  const applied = office.submit(
    owner,
    'RecordDecisionApplication',
    { receipt: localReceipt(office, decision) },
    appealId,
  );
  office.confirm(owner, decision, [applied.id]);
  office.serve(owner, members[0], decision);
  office.submit(
    office.clerk,
    'RecordCaseReceipt',
    rehearingFiling(world, { remandDecisionId: decision.decisionId }),
    rehearingId,
  );
  const chair = world.actor(others[0]);
  office.route(chair, rehearingId, world.rehearing.policyId);
  const cut = office.freeze(chair, rehearingId);
  const excluded = panelSnapshot(world, rehearingId, cut, world.rehearing, [others[0], judge]);
  assert.deepEqual(office.refusal(chair, 'ConstitutePanel', excluded, rehearingId), {
    status: 409,
    code: 'REMAND_PANEL_CONFLICT',
  });
  const kept = panelSnapshot(world, rehearingId, cut, world.rehearing, [others[0], members[1]]);
  office.submit(chair, 'ConstitutePanel', kept, rehearingId);
});
