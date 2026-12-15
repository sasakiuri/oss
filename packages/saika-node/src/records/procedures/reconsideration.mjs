// SPDX-License-Identifier: MIT
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest, receiptScopeKey } from '../../procedure-validation.mjs';
import { resolveIssuedProcedure } from '../../rule-manifest.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';

import {
  assignedCase,
  changeCase,
  hasDecisionClosure,
  hasOpenAppeal,
  recordCommand,
  recordConfirmedApplication,
  requireRecord,
  requireValue,
  saveNextRecord,
  saveRecord,
  saveStatusRecord,
  unresolvedConflict,
} from './procedure-case.mjs';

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
  saveNext,
  saveStatus,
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
    saveNext('decision-outbox', decisionId, { ...outbox, reconsiderationReceiptId: cmd.commandId });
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
  return recordConfirmedApplication({ saveNext, saveStatus }, decisionId, outbox, status, [receiptId], {
    pendingTargetIds: [],
  });
}

export function reconsiderationSource(store, w, actor, current, proposal, { applied = false } = {}) {
  const [effect] = proposal.effects;
  const target = effect.target;
  requireValue(
    current.caseKind === 'RECONSIDERATION' &&
      proposal.effects.length === 1 &&
      effect.kind === 'AUTHORIZE_RECONSIDERATION' &&
      target.targetKind === 'PROCEDURE' &&
      target.targetId !== current.caseId &&
      target.ownerNodeId === store.ownerNodeId &&
      target.ownerEpoch === store.ownerEpoch,
    'RECONSIDERATION_TARGET_MISMATCH',
  );
  const { current: source } = assignedCase(store, w, actor, target.targetId);
  const previous = requireRecord(store, w, 'decisions', effect.payload.decisionId);
  const original = previous.value;
  requireValue(
    previous.caseId === source.caseId &&
      original.decisionId === source.decisionHeadId &&
      original.recordOrigin === 'NATIVE_ISSUANCE' &&
      original.proposal.effects.every((e) => ['MANUAL_OUTCOME_ONLY', 'SET_ENTRY_STATUS'].includes(e.kind)) &&
      isDeepStrictEqual(source.scope, proposal.scope) &&
      effect.payload.permittedScopeDigest === receiptScopeKey(source.scope) &&
      !hasOpenAppeal(store, w, actor.meetId, original.decisionId),
    'RECONSIDERATION_SOURCE_MISMATCH',
  );
  const { bundle, manifest } = resolveIssuedProcedure(store.db, w, actor.meetId, original);
  const remedy = bundle.appealPolicies.find((p) => p.policyId === original.proposal.appealPolicyId);
  requireValue(
    remedy?.reconsiderationAuthorityPolicyId === proposal.procedurePolicyId &&
      proposal.ruleManifestDigest === digest(manifest) &&
      remedy.automaticStay === 'NONE',
    'RECONSIDERATION_AUTHORITY_REQUIRED',
  );
  const previousStatus = requireRecord(store, w, 'decision-status', original.decisionId).value;
  requireValue(
    previousStatus.currentHeadId === original.decisionId &&
      !previousStatus.stayedEffectIds.length &&
      (applied && source.reconsideration
        ? previousStatus.reviewStatus === 'REVIEW_REQUIRED'
        : previousStatus.reviewStatus === 'CURRENT' &&
          !source.reconsideration &&
          source.caseRevision === target.expectedRevision &&
          (source.lifecycle === 'DECIDED' || hasDecisionClosure(source))),
    'TARGET_REVISION_STALE',
  );
  return { source, original, previousStatus };
}

/** RecordDecisionApplication and ConfirmDecisionApplication of a reconsideration permit, which reopens its source. */
export function applyReconsiderationPermit(store, { w, actor, cmd, bytes, rid, caseId, decision, current, get }) {
  const { source, original, previousStatus } = reconsiderationSource(store, w, actor, current, decision.proposal, {
    applied: true,
  });
  requireValue(!unresolvedConflict(store, w, source.caseId, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
  const outbox = requireRecord(store, w, 'decision-outbox', rid);
  return applyReconsideration({
    cmd,
    actor,
    decision,
    current,
    source,
    original,
    status: get('decision-status', rid),
    outbox: outbox.value,
    get,
    save: (kind, id, rev, value) => saveRecord(store, w, caseId, kind, id, rev, value, actor),
    saveNext: (kind, id, value) => saveNextRecord(store, w, caseId, kind, id, value, actor),
    saveStatus: (value, changes) => saveStatusRecord(store, w, caseId, value, changes, actor),
    recordActor: () => recordCommand(store, w, caseId, actor, cmd.commandId, bytes),
    verifyEvidence: (ref) => store.blobs.content(w, actor.principalId, ref.digest, current.scope),
    reopen: (basis) => {
      saveStatusRecord(store, w, source.caseId, previousStatus, { reviewStatus: 'REVIEW_REQUIRED' }, actor);
      changeCase(
        store,
        w,
        source,
        { lifecycle: 'ROUTED', closureRecord: undefined, reconsideration: basis },
        { authorizationDecisionId: rid, receiptId: cmd.commandId, basis },
      );
    },
  });
}
