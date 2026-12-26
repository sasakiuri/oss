// SPDX-License-Identifier: Apache-2.0
// Paper stays (SET_STAY): an order on its own case suspends filed manual outcomes of a decision under appeal.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { example } from './support/procedure-fixtures.mjs';
import { procedureOffice } from './support/procedure-office.mjs';

function stayOffice(t) {
  const office = procedureOffice(t);
  const judge = office.appoint();
  const decider = office.policy();
  const stays = office.policy({ permittedEffectKinds: ['SET_STAY'] });
  office.adopt([decider, stays], { appealPolicies: [office.appealPolicy({ stayScopePolicyId: stays.policyId })] });
  // The original ruling carries two filed manual outcomes on its own case.
  const originalId = office.file();
  const appealId = randomUUID();
  const reader = office.official(judge, [originalId]);
  const { decision: original } = office.decide(reader, judge, originalId, decider, {
    effects: (target) => [office.manualEffect(target), office.manualEffect(target)],
  });
  office.fileAppeal(original.decisionId, { caseId: appealId });
  return { office, judge, decider, stays, original, originalId, appealId };
}

/** Routes a new stay case and returns a SET_STAY proposal on the original decision. */
function stayProposal(world, actor, payload, changes = {}) {
  const { office, stays, original, appealId } = world;
  const caseId = changes.caseId ?? office.file();
  const official = { ...actor, caseIds: [...actor.caseIds, caseId] };
  office.route(official, caseId, stays.policyId);
  const cut = office.freeze(official, caseId);
  const status = office.read(official, 'decision-status', original.decisionId);
  const target = {
    targetKind: 'PROCEDURE',
    targetId: original.decisionId,
    ownerNodeId: office.config.nodeId,
    ownerEpoch: office.config.ownerEpoch,
    expectedRevision: status.statusRevision,
    ...changes.target,
  };
  const effect = {
    effectId: randomUUID(),
    kind: 'SET_STAY',
    target,
    payload: { decisionId: original.decisionId, appealCaseId: appealId, status: 'STAY', expiresAt: null, ...payload },
  };
  return {
    official,
    caseId,
    proposal: office.proposal(caseId, cut, stays, { affectedTargets: [target], effects: [effect] }),
  };
}

/** The receipt that applies a stay order at the original decision. */
function stayReceipt(office, decision) {
  const [effect] = decision.proposal.effects;
  return office.applicationReceipt(decision, effect, {
    resultingRevision: String(BigInt(effect.target.expectedRevision) + 1n),
  });
}

test('a stay order suspends the named outcome at the source and only the order owner applies it', (t) => {
  const world = stayOffice(t);
  const { office, judge, original, originalId, appealId } = world;
  const [first, second] = original.proposal.effects;
  const actor = office.official(judge, [originalId, appealId], { manualOutcomeOwner: office.owner });
  const { official, caseId, proposal } = stayProposal(world, actor, { effectIds: [first.effectId] });
  office.draft(official, proposal);
  const order = office.issue(official, proposal, world.stays, judge);
  assert.equal(office.read(official, 'decision-status', order.decisionId).effectStatus, 'PENDING');

  const apply = (principal) =>
    office.refusal(principal, 'RecordDecisionApplication', { receipt: stayReceipt(office, order) }, caseId);
  assert.deepEqual(apply(official), { status: 403, code: 'TARGET_OWNER_MANDATE_REQUIRED' });
  // The order's own check reads the target set with the decision, before the owner binding (the shared application
  // checks the binding first).
  const elsewhere = { receipt: { ...stayReceipt(office, order), targetSetDigest: 'sha256:' + '0'.repeat(64) } };
  assert.deepEqual(office.refusal(official, 'RecordDecisionApplication', elsewhere, caseId), {
    status: 409,
    code: 'DECISION_NOT_CURRENT',
  });
  const owner = { ...official, stayOwner: office.owner };
  const receipt = { receipt: stayReceipt(office, order) };
  const applied = office.submit(owner, 'RecordDecisionApplication', receipt, caseId);
  assert.deepEqual(office.read(owner, 'application-receipts', applied.id), receipt.receipt);
  // A repeated report of the same application returns the recorded receipt.
  assert.deepEqual(office.submit(owner, 'RecordDecisionApplication', receipt, caseId), applied);
  const source = office.read(owner, 'decision-status', original.decisionId);
  assert.equal(source.statusRevision, '2');
  assert.deepEqual(source.stayedEffectIds, [first.effectId]);

  // At the source, the stayed outcome cannot be applied and the decision cannot be confirmed.
  const manual = { ...owner, caseIds: [originalId] };
  const stayed = { receipt: office.manualReceipt(manual, original, first) };
  assert.deepEqual(office.refusal(manual, 'RecordDecisionApplication', stayed, originalId), {
    status: 409,
    code: 'DECISION_EFFECT_STAYED',
  });
  const other = office.applyManual(manual, original, second);
  assert.deepEqual(
    office.refusal(manual, 'ConfirmDecisionApplication', office.confirmPayload(original, [other.id]), originalId),
    { status: 409, code: 'DECISION_EFFECT_STAYED' },
  );

  // The order itself is confirmed with its single receipt.
  assert.deepEqual(
    office.refusal(official, 'ConfirmDecisionApplication', office.confirmPayload(order, [randomUUID()]), caseId),
    { status: 409, code: 'APPLICATION_RECEIPT_SET_MISMATCH' },
  );
  office.confirm(official, order, [applied.id]);
  const confirmed = office.read(official, 'decision-status', order.decisionId);
  assert.equal(confirmed.effectStatus, 'APPLIED');
  assert.deepEqual(confirmed.pendingTargetIds, []);
  assert.deepEqual(office.confirm(official, order, [applied.id]), {
    kind: 'decision-status',
    id: order.decisionId,
    schemaId: 'DecisionStatus',
    href: `/api/v3/resources/decision-status/${order.decisionId}`,
  });
  assert.equal(office.caseOf(caseId).lifecycle, 'DECIDED');
});

test('a later submission on the stay case allows application but keeps the served order open', (t) => {
  const world = stayOffice(t);
  const { office, judge, original, originalId, appealId } = world;
  const [first] = original.proposal.effects;
  const actor = office.official(judge, [originalId, appealId], {
    stayOwner: office.owner,
    manualOutcomeOwner: office.owner,
  });
  const { official, caseId, proposal } = stayProposal(world, actor, { effectIds: [first.effectId] });
  office.draft(official, proposal);
  const order = office.issue(official, proposal, world.stays, judge);
  office.submit(
    office.clerk,
    'RecordPartySubmission',
    { ...example('RecordPartySubmission'), caseId, expectedCaseRevision: office.caseOf(caseId).caseRevision },
    caseId,
  );
  const applied = office.submit(official, 'RecordDecisionApplication', { receipt: stayReceipt(office, order) }, caseId);
  office.confirm(official, order, [applied.id]);
  assert.deepEqual(office.read(official, 'decision-status', original.decisionId).stayedEffectIds, [first.effectId]);
  const noticeIds = office.serve(official, judge, order);
  const desk = office.desk(official, caseId).deskActions;
  assert.equal(desk.decisionEffectStatus, 'APPLIED');
  assert.equal(desk.noticeState, 'RECIPIENTS_CONFIRMED');
  assert.equal(Object.hasOwn(desk, 'canCloseResolved'), false);
  assert.deepEqual(
    office.refusal(official, 'CloseProcedureCase', office.closePayload(official, caseId, { noticeIds }), caseId),
    {
      status: 409,
      code: 'CLOSURE_OBLIGATIONS_PENDING',
    },
  );
  assert.equal(office.caseOf(caseId).lifecycle, 'DECIDED');
});

test('a stay order is checked against its appeal, source revision and adopted stay authority', (t) => {
  const world = stayOffice(t);
  const { office, judge, original, originalId, appealId } = world;
  const [first] = original.proposal.effects;
  const actor = office.official(judge, [originalId, appealId]);
  const draft = (payload, changes) => {
    const { official, proposal } = stayProposal(world, actor, { effectIds: [first.effectId], ...payload }, changes);
    return office.refusal(official, 'DraftDecision', { proposal }, proposal.caseId);
  };
  assert.deepEqual(draft({ effectIds: [randomUUID()] }), { status: 409, code: 'STAY_TARGET_MISMATCH' });
  assert.deepEqual(draft({ appealCaseId: originalId }), { status: 409, code: 'STAY_TARGET_MISMATCH' });
  assert.deepEqual(draft({}, { target: { expectedRevision: '2' } }), { status: 409, code: 'TARGET_REVISION_STALE' });
  assert.deepEqual(draft({ expiresAt: new Date(Date.now() + 60000).toISOString() }), {
    status: 409,
    code: 'TIMED_STAY_UNAVAILABLE',
  });
  assert.deepEqual(draft({ status: 'LIFT', stayOrderId: randomUUID() }), { status: 409, code: 'STAY_ORDER_MISMATCH' });

  // A case routed to another policy has no stay authority, whatever its permitted effects.
  const caseId = office.file();
  const official = { ...actor, caseIds: [...actor.caseIds, caseId] };
  office.route(official, caseId, world.decider.policyId);
  const cut = office.freeze(official, caseId);
  const { proposal } = stayProposal(world, actor, { effectIds: [first.effectId] });
  const misrouted = office.proposal(caseId, cut, world.decider, {
    affectedTargets: proposal.affectedTargets,
    effects: proposal.effects,
  });
  assert.deepEqual(office.refusal(official, 'DraftDecision', { proposal: misrouted }, caseId), {
    status: 409,
    code: 'STAY_AUTHORITY_REQUIRED',
  });
});

test('a lifted stay releases the outcome, and each order closes its case after service', (t) => {
  const world = stayOffice(t);
  const { office, judge, original, originalId, appealId } = world;
  const [first, second] = original.proposal.effects;
  const actor = office.official(judge, [originalId, appealId], {
    stayOwner: office.owner,
    manualOutcomeOwner: office.owner,
  });
  const stay = stayProposal(world, actor, { effectIds: [first.effectId, second.effectId] });
  office.draft(stay.official, stay.proposal);
  const order = office.issue(stay.official, stay.proposal, world.stays, judge);
  const applied = office.submit(
    stay.official,
    'RecordDecisionApplication',
    { receipt: stayReceipt(office, order) },
    stay.caseId,
  );
  office.confirm(stay.official, order, [applied.id]);

  const lift = stayProposal(
    { ...world },
    { ...actor, caseIds: [...actor.caseIds, stay.caseId] },
    {
      status: 'LIFT',
      stayOrderId: order.decisionId,
      effectIds: [first.effectId],
    },
  );
  office.draft(lift.official, lift.proposal);
  const release = office.issue(lift.official, lift.proposal, world.stays, judge);
  const lifted = office.submit(
    lift.official,
    'RecordDecisionApplication',
    { receipt: stayReceipt(office, release) },
    lift.caseId,
  );
  office.confirm(lift.official, release, [lifted.id]);
  const source = office.read(lift.official, 'decision-status', original.decisionId);
  assert.equal(source.statusRevision, '3');
  assert.deepEqual(source.stayedEffectIds, [second.effectId]);

  // Each order is served on its own case, which then closes like other decided cases.
  for (const [caseId, decision] of [
    [stay.caseId, order],
    [lift.caseId, release],
  ]) {
    assert.deepEqual(
      office.refusal(lift.official, 'CloseProcedureCase', office.closePayload(lift.official, caseId), caseId),
      { status: 409, code: 'CLOSURE_OBLIGATIONS_PENDING' },
    );
    office.serve(lift.official, judge, decision);
    const desk = office.desk(lift.official, caseId).deskActions;
    assert.equal(desk.decisionEffectStatus, 'APPLIED');
    assert.equal(desk.noticeState, 'RECIPIENTS_CONFIRMED');
    assert.equal(desk.canCloseResolved, true);
    office.submit(lift.official, 'CloseProcedureCase', office.closePayload(lift.official, caseId), caseId);
    assert.equal(office.caseOf(caseId).closureRecord.closure, 'RESOLVED');
  }
  // The original decision keeps the remaining stay.
  assert.deepEqual(office.read(lift.official, 'decision-status', original.decisionId).stayedEffectIds, [
    second.effectId,
  ]);
});
