// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest, containsScope } from '../../procedure-validation.mjs';
import { resolveIssuedRemedy } from '../../rule-manifest.mjs';
import { requireValue } from '../../wire.mjs';
import { recordedReceipt } from '../cases/procedure-records.mjs';

import {
  applicationRecords,
  assignedCase,
  confirmRecordedApplication,
  requireCurrentApplicationDecision,
  requireEffectOwnerMandate,
  requireReceiptSet,
  requireRecord,
  saveNextRecord,
  saveStatusRecord,
  unresolvedConflict,
  verifyAppliedReceipt,
} from './procedure-case.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

export function stayedEffects(orders) {
  return [...new Set(orders.flatMap((order) => order.effectIds))].sort();
}

export function applyPaperStay(orders, orderId, { status, effectIds, appealCaseId, stayOrderId, expiresAt }) {
  requireValue(expiresAt === null, 'TIMED_STAY_UNAVAILABLE');
  requireValue(
    appealCaseId && effectIds.length && new Set(effectIds).size === effectIds.length,
    'STAY_EFFECTS_INVALID',
  );
  if (status === 'STAY') {
    requireValue(!stayOrderId && !orders.some((order) => order.orderId === orderId), 'STAY_ORDER_MISMATCH');
    return [...orders, { orderId, appealCaseId, effectIds: [...effectIds].sort() }];
  }
  const original = orders.find((order) => order.orderId === stayOrderId);
  requireValue(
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
  const { decisionId, proposal } = decision;
  const [effect] = proposal.effects,
    { target } = effect;
  const { confirming, request: receipt } = requireCurrentApplicationDecision({
    cmd,
    decision,
    current,
    status,
    outbox,
    requireTargetSet: true,
  });
  if (!confirming) {
    requireEffectOwnerMandate(actor, 'SET_STAY', { nodeId: target.ownerNodeId, epoch: target.ownerEpoch });
    const next = String(BigInt(target.expectedRevision) + 1n);
    verifyAppliedReceipt(
      decision,
      receipt,
      {
        effectId: effect.effectId,
        targetId: target.targetId,
        ownerNodeId: target.ownerNodeId,
        ownerEpoch: target.ownerEpoch,
        resultingRevision: next,
      },
      { requireEvidence: true },
    );
    if (outbox.stayReceiptId) return recordedReceipt(get, outbox.stayReceiptId, receipt);
    requireValue(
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
  requireReceiptSet(
    [id],
    cmd.payload.receiptIds,
    Boolean(id) && get('application-receipts', id).decisionId === decisionId,
  );
  return confirmRecordedApplication(
    { saveNext, saveStatus, recordActor },
    {
      decisionId,
      outbox,
      status,
      receiptIds: [id],
      alreadyApplied: status.effectStatus === 'APPLIED' && outbox.applicationState === 'APPLIED',
      statusReady: outbox.applicationState === 'PENDING' && status.effectStatus === 'PENDING',
    },
  );
}

/** @param {DeliberationStore} store */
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
  const { manifest, remedy } = resolveIssuedRemedy(store.db, w, actor.meetId, original);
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

/**
 * RecordDecisionApplication and ConfirmDecisionApplication of a stay order, recorded at the original decision.
 * @param {DeliberationStore} store
 */
export function applyStayOrder(store, application) {
  const { w, actor, cmd, rid, decision, current, get } = application;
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
    ...applicationRecords(store, application, { at: undefined, evidenceScope: current.scope }),
    outbox: outbox.value,
    get,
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
