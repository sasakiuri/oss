// SPDX-License-Identifier: MIT
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest, containsScope } from '../../procedure-validation.mjs';
import { resolveIssuedProcedure } from '../../rule-manifest.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';

import {
  assignedCase,
  recordCommand,
  recordConfirmedApplication,
  requireRecord,
  requireValue,
  saveNextRecord,
  saveRecord,
  saveStatusRecord,
  unresolvedConflict,
} from './procedure-case.mjs';

function check(condition, code, status = 409) {
  if (!condition) throw new ApiError(status, code);
}

export function stayedEffects(orders) {
  return [...new Set(orders.flatMap((order) => order.effectIds))].sort();
}

export function applyPaperStay(orders, orderId, { status, effectIds, appealCaseId, stayOrderId, expiresAt }) {
  check(expiresAt === null, 'TIMED_STAY_UNAVAILABLE');
  check(appealCaseId && effectIds.length && new Set(effectIds).size === effectIds.length, 'STAY_EFFECTS_INVALID');
  if (status === 'STAY') {
    check(!stayOrderId && !orders.some((order) => order.orderId === orderId), 'STAY_ORDER_MISMATCH');
    return [...orders, { orderId, appealCaseId, effectIds: [...effectIds].sort() }];
  }
  const original = orders.find((order) => order.orderId === stayOrderId);
  check(
    status === 'LIFT' &&
      original?.appealCaseId === appealCaseId &&
      effectIds.every((id) => original.effectIds.includes(id)),
    'STAY_ORDER_MISMATCH',
  );
  const remaining = original.effectIds.filter((id) => !effectIds.includes(id));
  return orders.flatMap((order) =>
    order !== original ? [order] : remaining.length ? [{ ...order, effectIds: remaining }] : [],
  );
}

// Called in the order owner's transaction. Its receipt is the record of what actually changed at the source.
export function reconcilePaperStay({
  cmd,
  actor,
  decision,
  current,
  sourceStatus,
  orders,
  status,
  outbox,
  get,
  save,
  saveNext,
  saveStatus,
  changeSource,
  recordActor,
  verifyEvidence,
}) {
  const { decisionId, decisionRevision, proposal } = decision;
  const [effect] = proposal.effects,
    { target } = effect;
  const receipt = cmd.payload.receipt,
    request = receipt ?? cmd.payload;
  check(
    current.decisionHeadId === decisionId &&
      current.lifecycle === 'DECIDED' &&
      current.admissibility === 'ADMISSIBLE' &&
      decision.recordOrigin === 'NATIVE_ISSUANCE' &&
      decision.statusAtRecord === 'ISSUED' &&
      status.currentHeadId === decisionId &&
      status.reviewStatus === 'CURRENT' &&
      !status.stayedEffectIds.length &&
      outbox.decisionId === decisionId &&
      isDeepStrictEqual(outbox.effects, [effect.effectId]) &&
      request.decisionId === decisionId &&
      request.decisionRevision === decisionRevision &&
      request.targetSetDigest === digest(proposal.affectedTargets),
    'DECISION_NOT_CURRENT',
  );
  if (receipt) {
    check(
      actor.stayOwner?.nodeId === target.ownerNodeId && actor.stayOwner.epoch === target.ownerEpoch,
      'TARGET_OWNER_MANDATE_REQUIRED',
      403,
    );
    const next = String(BigInt(target.expectedRevision) + 1n);
    const expected = validateRecord('ApplicationReceipt', {
      decisionId,
      decisionRevision,
      proposalDigest: proposal.proposalDigest,
      targetSetDigest: request.targetSetDigest,
      effectId: effect.effectId,
      targetId: target.targetId,
      ownerNodeId: target.ownerNodeId,
      ownerEpoch: target.ownerEpoch,
      applicationRevision: '1',
      status: 'APPLIED',
      resultingRevision: next,
      evidenceRefs: receipt.evidenceRefs,
    });
    check(isDeepStrictEqual(expected, receipt) && receipt.evidenceRefs.length, 'APPLICATION_RECEIPT_MISMATCH');
    if (outbox.stayReceiptId) {
      check(
        isDeepStrictEqual(get('application-receipts', outbox.stayReceiptId), receipt),
        'APPLICATION_RECEIPT_CONFLICT',
      );
      return resourceRef('application-receipts', outbox.stayReceiptId);
    }
    check(
      sourceStatus.statusRevision === target.expectedRevision &&
        outbox.applicationState === 'PENDING' &&
        status.effectStatus === 'PENDING',
      'TARGET_REVISION_STALE',
    );
    for (const ref of receipt.evidenceRefs) verifyEvidence(ref);
    const active = applyPaperStay(orders, decisionId, effect.payload);
    recordActor();
    changeSource(active);
    saveNext('decision-outbox', decisionId, { ...outbox, stayReceiptId: cmd.commandId });
    return save('application-receipts', cmd.commandId, 1, receipt);
  }
  const id = outbox.stayReceiptId;
  check(
    id && isDeepStrictEqual(cmd.payload.receiptIds, [id]) && get('application-receipts', id).decisionId === decisionId,
    'APPLICATION_RECEIPT_SET_MISMATCH',
  );
  if (status.effectStatus === 'APPLIED' && outbox.applicationState === 'APPLIED')
    return resourceRef('decision-status', decisionId);
  check(outbox.applicationState === 'PENDING' && status.effectStatus === 'PENDING', 'APPLICATION_STATUS_STALE');
  recordActor();
  return recordConfirmedApplication({ saveNext, saveStatus }, decisionId, outbox, status, [id], {
    pendingTargetIds: [],
  });
}

export function paperStaySource(store, w, actor, current, proposal, recorded = false) {
  const [effect] = proposal.effects,
    { target, payload } = effect;
  requireValue(
    current.caseKind === 'OTHER' &&
      proposal.effects.length === 1 &&
      effect.kind === 'SET_STAY' &&
      proposal.affectedTargets.length === 1 &&
      isDeepStrictEqual(proposal.affectedTargets[0], target) &&
      target.targetKind === 'PROCEDURE' &&
      target.targetId === payload.decisionId &&
      target.ownerNodeId === store.ownerNodeId &&
      target.ownerEpoch === store.ownerEpoch &&
      payload.appealCaseId &&
      payload.appealCaseId !== current.caseId,
    'STAY_TARGET_MISMATCH',
  );
  const { caseId, value: original } = requireRecord(store, w, 'decisions', payload.decisionId);
  const source = assignedCase(store, w, actor, caseId).current;
  const appeal = assignedCase(store, w, actor, payload.appealCaseId).current;
  requireValue(
    caseId !== current.caseId &&
      appeal.caseKind === 'APPEAL' &&
      appeal.appealedDecisionId === original.decisionId &&
      containsScope(appeal.scope, current.scope) &&
      isDeepStrictEqual(source.scope, current.scope) &&
      original.recordOrigin === 'NATIVE_ISSUANCE' &&
      original.statusAtRecord === 'ISSUED' &&
      original.proposal.effects.every((e) => e.kind === 'MANUAL_OUTCOME_ONLY') &&
      payload.effectIds.every((id) => original.proposal.effects.some((e) => e.effectId === id)),
    'STAY_TARGET_MISMATCH',
  );
  const { manifest, bundle } = resolveIssuedProcedure(store.db, w, actor.meetId, original);
  const remedy = bundle.appealPolicies.find((p) => p.policyId === original.proposal.appealPolicyId);
  requireValue(
    remedy?.stayScopePolicyId === proposal.procedurePolicyId &&
      proposal.ruleManifestDigest === digest(manifest) &&
      remedy.automaticStay === 'NONE',
    'STAY_AUTHORITY_REQUIRED',
  );
  const sourceStatus = requireRecord(store, w, 'decision-status', original.decisionId).value;
  const sourceOutbox = requireRecord(store, w, 'decision-outbox', original.decisionId);
  const orders = sourceOutbox.value.paperStayOrders ?? [];
  if (!recorded) {
    requireValue(
      !unresolvedConflict(store, w, caseId, actor.personId) &&
        !unresolvedConflict(store, w, appeal.caseId, actor.personId),
      'CONFLICT_REVIEW_REQUIRED',
    );
    requireValue(
      source.decisionHeadId === original.decisionId &&
        sourceStatus.currentHeadId === original.decisionId &&
        source.lifecycle === 'DECIDED' &&
        ['CURRENT', 'UNDER_APPEAL'].includes(sourceStatus.reviewStatus) &&
        sourceStatus.effectStatus === 'MANUAL_RECONCILIATION_REQUIRED' &&
        sourceStatus.statusRevision === target.expectedRevision &&
        isDeepStrictEqual(stayedEffects(orders), [...sourceStatus.stayedEffectIds].sort()),
      'TARGET_REVISION_STALE',
    );
    if (payload.status === 'STAY') {
      requireValue(appeal.lifecycle !== 'CLOSED', 'STAY_APPEAL_CLOSED');
      const settled = store.db
        .prepare(
          `SELECT 1 FROM procedure_records WHERE workspace=? AND case_id=? AND kind='application-receipts'
        AND json_extract(record,'$.decisionId')=? AND json_extract(record,'$.status')='APPLIED'
        AND json_extract(record,'$.effectId') IN (SELECT value FROM json_each(?)) LIMIT 1`,
        )
        .get(w, caseId, original.decisionId, JSON.stringify(payload.effectIds));
      requireValue(!settled, 'STAY_EFFECT_ALREADY_APPLIED');
    }
    applyPaperStay(orders, proposal.proposalId, payload);
  }
  return { source, original, sourceStatus, sourceOutbox, orders };
}

/** RecordDecisionApplication and ConfirmDecisionApplication of a stay order, recorded at the original decision. */
export function applyStayOrder(store, { w, actor, cmd, bytes, rid, caseId, decision, current, get }) {
  const outbox = requireRecord(store, w, 'decision-outbox', rid);
  const { source, original, sourceStatus, sourceOutbox, orders } = paperStaySource(
    store,
    w,
    actor,
    current,
    decision.proposal,
    Boolean(outbox.value.stayReceiptId),
  );
  return reconcilePaperStay({
    cmd,
    actor,
    decision,
    current,
    sourceStatus,
    orders,
    status: get('decision-status', rid),
    outbox: outbox.value,
    get,
    recordActor: () => recordCommand(store, w, caseId, actor, cmd.commandId, bytes),
    verifyEvidence: (ref) => store.blobs.content(w, actor.principalId, ref.digest, current.scope),
    save: (kind, id, rev, value) => saveRecord(store, w, caseId, kind, id, rev, value, actor),
    saveNext: (kind, id, value) => saveNextRecord(store, w, caseId, kind, id, value, actor),
    saveStatus: (value, changes) => saveStatusRecord(store, w, caseId, value, changes, actor),
    changeSource: (active) => {
      saveNextRecord(
        store,
        w,
        source.caseId,
        'decision-outbox',
        original.decisionId,
        { ...sourceOutbox.value, paperStayOrders: active },
        actor,
      );
      saveStatusRecord(store, w, source.caseId, sourceStatus, { stayedEffectIds: stayedEffects(active) }, actor);
    },
  });
}
