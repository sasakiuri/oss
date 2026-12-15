// SPDX-License-Identifier: MIT
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';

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
    changeSource(active, next);
    save('decision-outbox', decisionId, 'next', { ...outbox, stayReceiptId: cmd.commandId });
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
  save('decision-outbox', decisionId, 'next', { ...outbox, applicationState: 'APPLIED', applicationReceiptIds: [id] });
  const rev = BigInt(status.statusRevision) + 1n;
  return save('decision-status', decisionId, rev, {
    ...status,
    statusRevision: String(rev),
    effectStatus: 'APPLIED',
    pendingTargetIds: [],
  });
}
