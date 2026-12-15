// SPDX-License-Identifier: MIT
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';

function check(value, code, status = 409) {
  if (!value) throw new ApiError(status, code);
}

export function applyReconsideration({
  cmd,
  actor,
  decision,
  current,
  source,
  original,
  status,
  outbox,
  get,
  save,
  reopen,
  verifyEvidence,
  recordActor,
}) {
  const { proposal, decisionId, decisionRevision } = decision;
  const [effect] = proposal.effects;
  const { target } = effect;
  const receipt = cmd.payload.receipt;
  const basis = {
    authorizationDecisionId: decisionId,
    previousDecisionId: original.decisionId,
    previousDecisionRevision: original.decisionRevision,
    permittedScopeDigest: effect.payload.permittedScopeDigest,
  };
  const targetSetDigest = digest(proposal.affectedTargets);
  const resultRevision = String(BigInt(target.expectedRevision) + 1n);
  const req = receipt ?? cmd.payload;
  check(
    current.lifecycle === 'DECIDED' &&
      current.admissibility === 'ADMISSIBLE' &&
      current.decisionHeadId === decisionId &&
      current.caseRevision === String(BigInt(proposal.expectedCaseRevision) + 1n) &&
      decision.recordOrigin === 'NATIVE_ISSUANCE' &&
      status.reviewStatus === 'CURRENT' &&
      status.currentHeadId === decisionId &&
      !status.stayedEffectIds.length &&
      outbox.decisionId === decisionId &&
      isDeepStrictEqual(outbox.effects, [effect.effectId]) &&
      req.decisionId === decisionId &&
      req.decisionRevision === decisionRevision &&
      req.targetSetDigest === targetSetDigest,
    'DECISION_NOT_CURRENT',
  );
  if (receipt) {
    check(
      actor.reconsiderationOwner?.nodeId === target.ownerNodeId &&
        actor.reconsiderationOwner.epoch === target.ownerEpoch,
      'TARGET_OWNER_MANDATE_REQUIRED',
      403,
    );
    const expected = validateRecord('ApplicationReceipt', {
      decisionId,
      decisionRevision,
      proposalDigest: proposal.proposalDigest,
      targetSetDigest,
      effectId: effect.effectId,
      targetId: source.caseId,
      ownerNodeId: target.ownerNodeId,
      ownerEpoch: target.ownerEpoch,
      applicationRevision: '1',
      status: 'APPLIED',
      resultingRevision: resultRevision,
      evidenceRefs: receipt.evidenceRefs,
    });
    check(isDeepStrictEqual(expected, receipt), 'APPLICATION_RECEIPT_MISMATCH');
    if (outbox.reconsiderationReceiptId) {
      check(
        isDeepStrictEqual(get('application-receipts', outbox.reconsiderationReceiptId), receipt),
        'APPLICATION_RECEIPT_CONFLICT',
      );
      return resourceRef('application-receipts', outbox.reconsiderationReceiptId);
    }
    check(
      source.caseRevision === target.expectedRevision &&
        !source.reconsideration &&
        source.decisionHeadId === original.decisionId &&
        outbox.applicationState === 'PENDING' &&
        status.effectStatus === 'PENDING',
      'TARGET_REVISION_STALE',
    );
    check(receipt.evidenceRefs.length > 0, 'APPLICATION_EVIDENCE_REQUIRED');
    for (const ref of receipt.evidenceRefs) verifyEvidence(ref);
    recordActor();
    reopen(basis);
    save('decision-outbox', decisionId, 'next', { ...outbox, reconsiderationReceiptId: cmd.commandId });
    return save('application-receipts', cmd.commandId, 1, receipt);
  }
  const receiptId = outbox.reconsiderationReceiptId;
  check(receiptId && isDeepStrictEqual(cmd.payload.receiptIds, [receiptId]), 'APPLICATION_RECEIPT_SET_MISMATCH');
  check(
    isDeepStrictEqual(source.reconsideration, basis) &&
      source.decisionHeadId === original.decisionId &&
      BigInt(source.caseRevision) >= BigInt(resultRevision) &&
      source.lifecycle === 'ROUTED',
    'APPLICATION_HEAD_STALE',
  );
  if (status.effectStatus === 'APPLIED' && outbox.applicationState === 'APPLIED')
    return resourceRef('decision-status', decisionId);
  check(
    status.effectStatus === 'PENDING' &&
      outbox.applicationState === 'PENDING' &&
      isDeepStrictEqual(status.pendingTargetIds, [source.caseId]),
    'APPLICATION_STATUS_STALE',
  );
  recordActor();
  save('decision-outbox', decisionId, 'next', {
    ...outbox,
    applicationState: 'APPLIED',
    applicationReceiptIds: [receiptId],
  });
  return save('decision-status', decisionId, BigInt(status.statusRevision) + 1n, {
    ...status,
    statusRevision: String(BigInt(status.statusRevision) + 1n),
    effectStatus: 'APPLIED',
    pendingTargetIds: [],
  });
}
