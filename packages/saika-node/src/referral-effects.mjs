// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { authorityPayloadDigest as digest } from './procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

function requireValue(value, code, status = 409) {
  if (!value) throw new ApiError(status, code);
}

/** Each command runs in the target owner's SQLite transaction, after the case, mandate and conflict checks. */
export function applyReferralEffect({
  db,
  cmd,
  actor,
  decision,
  current,
  status,
  outbox,
  policy,
  ownerNodeId,
  ownerEpoch,
  get,
  save,
  change,
  verifyEvidence,
  recordActor,
  now,
}) {
  const { operation, payload, commandId } = cmd;
  const confirming = operation === 'ConfirmDecisionApplication';
  const request = confirming ? payload : payload.receipt;
  const { proposal, authority, decisionId, decisionRevision } = decision;
  const { proposalDigest, ...proposalBody } = proposal;
  const target = proposal.affectedTargets[0],
    effect = proposal.effects[0];
  requireValue(
    decision.statusAtRecord === 'ISSUED' &&
      decision.recordOrigin === 'NATIVE_ISSUANCE' &&
      current.decisionHeadId === decisionId &&
      current.lifecycle === 'DECIDED' &&
      current.admissibility === 'ADMISSIBLE' &&
      status.currentHeadId === decisionId &&
      status.reviewStatus === 'CURRENT' &&
      !status.stayedEffectIds.length &&
      request.decisionRevision === decisionRevision &&
      request.decisionId === decisionId,
    'DECISION_NOT_CURRENT',
  );
  requireValue(
    digest(proposalBody) === proposalDigest &&
      proposal.affectedTargets.length === 1 &&
      proposal.effects.length === 1 &&
      target.targetKind === 'PROCEDURE' &&
      target.targetId === current.caseId &&
      effect.kind === 'REFERRAL_ONLY' &&
      isDeepStrictEqual(effect.target, target) &&
      policy.permittedEffectKinds.includes(effect.kind) &&
      target.expectedRevision === proposal.expectedCaseRevision,
    'REFERRAL_PROFILE_UNAVAILABLE',
  );
  requireValue(
    outbox.decisionId === decisionId && isDeepStrictEqual(outbox.effects, [effect.effectId]),
    'REFERRAL_OUTBOX_MISMATCH',
  );
  const registered =
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='procedure_owner'").get() &&
    db.prepare('SELECT node,epoch FROM procedure_owner WHERE singleton=1').get();
  requireValue(
    registered &&
      registered.node === ownerNodeId &&
      registered.epoch === ownerEpoch &&
      target.ownerNodeId === ownerNodeId &&
      target.ownerEpoch === ownerEpoch,
    'TARGET_OWNER_STALE',
  );
  if (!confirming)
    requireValue(
      actor.referralOwner?.nodeId === ownerNodeId && actor.referralOwner?.epoch === ownerEpoch,
      'TARGET_OWNER_MANDATE_REQUIRED',
      403,
    );
  const targetSetDigest = digest(proposal.affectedTargets);
  requireValue(request.targetSetDigest === targetSetDigest, 'TARGET_SET_MISMATCH');
  const issuedRevision = BigInt(target.expectedRevision) + 1n;
  const resultingRevision = String(issuedRevision + 1n);
  const issuedDigest = digest({
    previous: proposal.factsDigest,
    event: { decisionId, cutDigest: authority.ballotCutDigest ?? proposal.evidenceCutDigest, proposalDigest },
  });
  const { referralId, externalAuthorityName } = effect.payload;
  const event = {
    decisionId,
    decisionRevision,
    proposalDigest,
    targetSetDigest,
    effectId: effect.effectId,
    referralId,
    externalAuthorityName,
  };
  const appliedDigest = digest({ previous: issuedDigest, event });
  const existing = db
    .prepare("SELECT case_id,record FROM procedure_records WHERE workspace=? AND kind='referral-register' AND id=?")
    .get(cmd.workspaceId, referralId);
  const entry = existing && JSON.parse(existing.record);
  if (entry)
    requireValue(existing.case_id === current.caseId && isDeepStrictEqual(entry.event, event), 'REFERRAL_ID_CONFLICT');
  if (!confirming) {
    requireValue(request.status === 'APPLIED', 'APPLICATION_STATUS_UNAVAILABLE', 422);
    const receipt = validateRecord('ApplicationReceipt', {
      decisionId,
      decisionRevision,
      proposalDigest,
      targetSetDigest,
      effectId: effect.effectId,
      targetId: target.targetId,
      ownerNodeId,
      ownerEpoch,
      applicationRevision: '1',
      resultingRevision,
      status: 'APPLIED',
      evidenceRefs: request.evidenceRefs,
    });
    requireValue(isDeepStrictEqual(request, receipt), 'APPLICATION_RECEIPT_MISMATCH');
    if (entry) {
      requireValue(
        isDeepStrictEqual(get('application-receipts', entry.receiptId), receipt),
        'APPLICATION_RECEIPT_CONFLICT',
      );
      return resourceRef('application-receipts', entry.receiptId);
    }
    requireValue(
      outbox.applicationState === 'PENDING' &&
        status.effectStatus === 'PENDING' &&
        isDeepStrictEqual(status.pendingTargetIds, [current.caseId]) &&
        current.caseRevision === String(issuedRevision) &&
        current.caseDigest === issuedDigest,
      'TARGET_REVISION_STALE',
    );
    for (const ref of receipt.evidenceRefs) verifyEvidence(ref);
    recordActor();
    save('referral-register', referralId, 1, {
      event,
      receiptId: commandId,
      ownerNodeId,
      ownerEpoch,
      appliedByPersonId: actor.personId,
      appliedAt: now,
      caseRevision: resultingRevision,
      caseDigest: appliedDigest,
    });
    change(event);
    return save('application-receipts', commandId, 1, receipt);
  }
  requireValue(entry && isDeepStrictEqual(payload.receiptIds, [entry.receiptId]), 'APPLICATION_RECEIPT_SET_MISMATCH');
  const receipt = get('application-receipts', entry.receiptId);
  requireValue(
    receipt.status === 'APPLIED' &&
      receipt.decisionId === decisionId &&
      receipt.decisionRevision === decisionRevision &&
      receipt.effectId === effect.effectId &&
      receipt.targetId === current.caseId &&
      receipt.proposalDigest === proposalDigest &&
      receipt.ownerNodeId === ownerNodeId &&
      receipt.ownerEpoch === ownerEpoch &&
      receipt.targetSetDigest === targetSetDigest &&
      receipt.resultingRevision === resultingRevision &&
      entry.caseRevision === resultingRevision &&
      entry.caseDigest === appliedDigest &&
      current.caseRevision === resultingRevision &&
      current.caseDigest === appliedDigest,
    'APPLICATION_HEAD_STALE',
  );
  if (
    status.effectStatus === 'APPLIED' &&
    status.pendingTargetIds.length === 0 &&
    outbox.applicationState === 'APPLIED' &&
    isDeepStrictEqual(outbox.applicationReceiptIds, [entry.receiptId])
  )
    return resourceRef('decision-status', decisionId);
  requireValue(
    outbox.applicationState === 'PENDING' &&
      status.effectStatus === 'PENDING' &&
      isDeepStrictEqual(status.pendingTargetIds, [current.caseId]),
    'APPLICATION_STATUS_STALE',
  );
  recordActor();
  const next = String(BigInt(status.statusRevision) + 1n);
  const outboxVersion = db
    .prepare(
      "SELECT CAST(MAX(version) AS TEXT) AS n FROM procedure_records WHERE workspace=? AND kind='decision-outbox' AND id=?",
    )
    .get(cmd.workspaceId, decisionId).n;
  save('decision-outbox', decisionId, BigInt(outboxVersion) + 1n, {
    ...outbox,
    applicationState: 'APPLIED',
    applicationReceiptIds: [entry.receiptId],
  });
  return save('decision-status', decisionId, next, {
    ...status,
    statusRevision: next,
    effectStatus: 'APPLIED',
    pendingTargetIds: [],
  });
}
