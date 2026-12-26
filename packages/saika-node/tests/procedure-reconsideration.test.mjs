// SPDX-License-Identifier: Apache-2.0
// Reconsideration (AUTHORIZE_RECONSIDERATION): a permit on its own case reopens a decided case for a new ruling.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { receiptScopeKey } from '../src/procedure-validation.mjs';

import { procedureOffice } from './support/procedure-office.mjs';

function reconsiderationOffice(t) {
  const office = procedureOffice(t);
  const judge = office.appoint();
  const decider = office.policy();
  const permits = office.policy({
    decisionKind: 'RECONSIDERATION',
    permittedEffectKinds: ['AUTHORIZE_RECONSIDERATION'],
  });
  office.adopt([decider, permits], {
    appealPolicies: [office.appealPolicy({ reconsiderationAuthorityPolicyId: permits.policyId })],
  });
  const sourceId = office.file();
  const permitId = office.file({ caseKind: 'RECONSIDERATION' });
  const actor = office.official(judge, [sourceId, permitId]);
  const { decision: original } = office.decide(actor, judge, sourceId, decider);
  office.route(actor, permitId, permits.policyId);
  const cut = office.freeze(actor, permitId);
  return { office, judge, decider, permits, sourceId, permitId, actor, original, cut };
}

/** An AUTHORIZE_RECONSIDERATION proposal on the source case at its current revision. */
function permitProposal({ office, permits, sourceId, permitId, original, cut }, payload = {}, target = {}) {
  const source = office.caseOf(sourceId);
  const affected = { ...office.caseTarget(sourceId), ...target };
  return office.proposal(permitId, cut, permits, {
    affectedTargets: [affected],
    effects: [
      {
        effectId: randomUUID(),
        kind: 'AUTHORIZE_RECONSIDERATION',
        target: affected,
        payload: { decisionId: original.decisionId, permittedScopeDigest: receiptScopeKey(source.scope), ...payload },
      },
    ],
  });
}

/** The receipt that reopens the source case at the revision after the permit's target revision. */
function reopening(office, permit, changes = {}) {
  const [effect] = permit.proposal.effects;
  return office.applicationReceipt(permit, effect, {
    resultingRevision: String(BigInt(effect.target.expectedRevision) + 1n),
    ...changes,
  });
}

test('a permit is drafted only on the current decision of its source case under the adopted authority', (t) => {
  const world = reconsiderationOffice(t);
  const { office, actor, permitId, sourceId } = world;
  const draft = (proposal) => office.refusal(actor, 'DraftDecision', { proposal }, permitId);
  assert.deepEqual(draft(permitProposal(world, {}, { targetId: permitId })), {
    status: 409,
    code: 'RECONSIDERATION_TARGET_MISMATCH',
  });
  assert.deepEqual(draft(permitProposal(world, { decisionId: randomUUID() })), { status: 404, code: 'NOT_FOUND' });
  assert.deepEqual(draft(permitProposal(world, { permittedScopeDigest: 'sha256:' + '0'.repeat(64) })), {
    status: 409,
    code: 'RECONSIDERATION_SOURCE_MISMATCH',
  });
  assert.deepEqual(draft(permitProposal(world, {}, { expectedRevision: '1' })), {
    status: 409,
    code: 'TARGET_REVISION_STALE',
  });
  // A reconsideration case decides only the permit.
  assert.deepEqual(draft(office.proposal(permitId, world.cut, world.permits)), {
    status: 409,
    code: 'RECONSIDERATION_TARGET_MISMATCH',
  });
  // An appeal against the source decision keeps it under review.
  office.fileAppeal(world.original.decisionId);
  assert.deepEqual(draft(permitProposal(world)), { status: 409, code: 'RECONSIDERATION_SOURCE_MISMATCH' });
  assert.equal(office.caseOf(sourceId).lifecycle, 'DECIDED');
});

test('the applied permit reopens the source case, which issues a superseding decision on the same procedure', (t) => {
  const world = reconsiderationOffice(t);
  const { office, judge, decider, actor, permitId, sourceId, original } = world;
  const permit = office.issue(actor, office.draft(actor, permitProposal(world)), world.permits, judge);
  const status = (id) => office.read(actor, 'decision-status', id);
  assert.equal(status(permit.decisionId).effectStatus, 'PENDING');

  const apply = (principal, receipt) => office.refusal(principal, 'RecordDecisionApplication', { receipt }, permitId);
  const manualOwner = { ...actor, manualOutcomeOwner: office.owner };
  assert.deepEqual(apply(manualOwner, reopening(office, permit)), {
    status: 403,
    code: 'TARGET_OWNER_MANDATE_REQUIRED',
  });
  // The permit's own check reads the target set with the decision, before the owner binding (the shared application
  // checks the binding first).
  const elsewhere = reopening(office, permit, { targetSetDigest: 'sha256:' + '0'.repeat(64) });
  assert.deepEqual(apply(manualOwner, elsewhere), { status: 409, code: 'DECISION_NOT_CURRENT' });
  const owner = { ...actor, reconsiderationOwner: office.owner };
  assert.deepEqual(apply(owner, reopening(office, permit, { evidenceRefs: [] })), {
    status: 409,
    code: 'APPLICATION_EVIDENCE_REQUIRED',
  });
  assert.deepEqual(apply(owner, reopening(office, permit, { resultingRevision: '9' })), {
    status: 409,
    code: 'APPLICATION_RECEIPT_MISMATCH',
  });
  const before = office.caseOf(sourceId);
  const receipt = { receipt: reopening(office, permit) };
  const applied = office.submit(owner, 'RecordDecisionApplication', receipt, permitId);
  assert.deepEqual(office.submit(owner, 'RecordDecisionApplication', receipt, permitId), applied);
  const reopened = office.caseOf(sourceId);
  assert.equal(reopened.lifecycle, 'ROUTED');
  assert.equal(reopened.caseRevision, String(BigInt(before.caseRevision) + 1n));
  assert.equal(reopened.decisionHeadId, original.decisionId);
  assert.deepEqual(reopened.reconsideration, {
    authorizationDecisionId: permit.decisionId,
    previousDecisionId: original.decisionId,
    previousDecisionRevision: original.decisionRevision,
    permittedScopeDigest: permit.proposal.effects[0].payload.permittedScopeDigest,
  });
  assert.equal(status(original.decisionId).reviewStatus, 'REVIEW_REQUIRED');

  // The source case waits for the confirmed permit and keeps its procedure.
  const routeAgain = {
    caseId: sourceId,
    expectedCaseRevision: reopened.caseRevision,
    policyId: decider.policyId,
    bodyId: null,
    routeReason: 'Route again',
    admissibility: 'ADMISSIBLE',
  };
  const freezeAgain = {
    caseId: sourceId,
    expectedCaseRevision: reopened.caseRevision,
    scope: reopened.scope,
    evidenceIds: [],
    partySubmissionIds: [],
  };
  assert.deepEqual(office.refusal(actor, 'FreezeCaseRecord', freezeAgain, sourceId), {
    status: 409,
    code: 'CASE_ALREADY_DECIDED',
  });
  assert.deepEqual(office.refusal(actor, 'RouteCase', routeAgain, sourceId), {
    status: 409,
    code: 'CASE_ALREADY_DECIDED',
  });
  office.confirm(actor, permit, [applied.id]);
  assert.equal(status(permit.decisionId).effectStatus, 'APPLIED');
  assert.deepEqual(office.refusal(actor, 'RouteCase', routeAgain, sourceId), {
    status: 409,
    code: 'RECONSIDERATION_ROUTE_PINNED',
  });
  const cut = office.freeze(actor, sourceId);
  const fresh = office.draft(actor, office.proposal(sourceId, cut, decider));
  const second = office.issue(actor, fresh, decider, judge);
  assert.equal(second.decisionRevision, '2');
  assert.equal(second.supersedesDecisionId, original.decisionId);
  assert.deepEqual(second.reconsideration, reopened.reconsideration);
  const superseded = status(original.decisionId);
  assert.equal(superseded.reviewStatus, 'SUPERSEDED');
  assert.equal(superseded.currentHeadId, second.decisionId);
  const decided = office.caseOf(sourceId);
  assert.equal(decided.lifecycle, 'DECIDED');
  assert.equal(decided.decisionHeadId, second.decisionId);
  assert.equal(decided.reconsideration, undefined);
  assert.equal(status(second.decisionId).effectStatus, 'MANUAL_RECONCILIATION_REQUIRED');
});

test('a served permit closes its own case once applied', (t) => {
  const world = reconsiderationOffice(t);
  const { office, judge, actor, permitId } = world;
  const permit = office.issue(actor, office.draft(actor, permitProposal(world)), world.permits, judge);
  const owner = { ...actor, reconsiderationOwner: office.owner };
  const applied = office.submit(owner, 'RecordDecisionApplication', { receipt: reopening(office, permit) }, permitId);
  assert.deepEqual(office.refusal(actor, 'ConfirmDecisionApplication', office.confirmPayload(permit, []), permitId), {
    status: 409,
    code: 'APPLICATION_RECEIPT_SET_MISMATCH',
  });
  office.confirm(actor, permit, [applied.id]);
  assert.equal(office.desk(actor, permitId).deskActions.canCloseResolved, undefined);
  office.serve(actor, judge, permit);
  const desk = office.desk(actor, permitId).deskActions;
  assert.equal(desk.canCloseResolved, true);
  assert.equal(desk.applicationBarrierId, permit.decisionId);
  office.submit(actor, 'CloseProcedureCase', office.closePayload(actor, permitId), permitId);
  const closed = office.caseOf(permitId);
  assert.equal(closed.lifecycle, 'CLOSED');
  assert.deepEqual(closed.closureRecord.applicationReceiptIds, [applied.id]);
});
