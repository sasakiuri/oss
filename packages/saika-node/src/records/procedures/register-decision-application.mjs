// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { requireValue } from '../../wire.mjs';
import { procedureRecord, recordedReceipt } from '../cases/procedure-records.mjs';

import { requireReceiptSet, verifyAppliedReceipt } from './procedure-case.mjs';

/** Confirmation requires the stored receipt, register entry and current case to describe the same revision. */
function confirmRegisterEntry(
  context,
  { entry, caseApplied, effect, targetSetDigest, resultingRevision, appliedDigest },
) {
  const { cmd, get, decision, current, ownerNodeId, ownerEpoch } = context;
  const { decisionId, decisionRevision, proposal } = decision;
  requireReceiptSet([entry?.receiptId], cmd.payload.receiptIds, Boolean(entry));
  const receipt = get('application-receipts', entry.receiptId);
  requireValue(
    caseApplied &&
      receipt.status === 'APPLIED' &&
      receipt.decisionId === decisionId &&
      receipt.decisionRevision === decisionRevision &&
      receipt.effectId === effect.effectId &&
      receipt.targetId === current.caseId &&
      receipt.proposalDigest === proposal.proposalDigest &&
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
  return [entry.receiptId];
}

/**
 * Apply the register effect and change the decided case within the owner's transaction.
 * @param {{issuedRevision: bigint, issuedDigest: string, targetSetDigest: string, confirming: boolean}} state
 * @param {import('./decision-effects.mjs').RegisterApplication} register
 */
export function applyRegisterEntry(context, state, register) {
  const {
    db,
    cmd,
    actor,
    decision,
    current,
    status,
    outbox,
    ownerNodeId,
    ownerEpoch,
    get,
    save,
    change,
    verifyEvidence,
    recordActor,
    now,
  } = context;
  const { issuedRevision, issuedDigest, targetSetDigest, confirming } = state;
  const { proposal, decisionId, decisionRevision } = decision;
  const { proposalDigest } = proposal;
  const target = proposal.affectedTargets[0],
    effect = proposal.effects[0];
  const resultingRevision = String(issuedRevision + 1n);
  const { kind } = register;
  const entryId = register.entryId(effect);
  const patch = register.patch?.(effect) ?? {};
  // The case shows the application when it holds what the application sets.
  const caseApplied = Object.entries(patch).every(([field, value]) => current[field] === value);
  const event = {
    decisionId,
    decisionRevision,
    proposalDigest,
    targetSetDigest,
    effectId: effect.effectId,
    ...register.event(effect, current),
  };
  const appliedDigest = digest({ previous: issuedDigest, event });
  const existing = procedureRecord(db, cmd.workspaceId, kind, entryId);
  const entry = existing?.value;
  if (entry)
    requireValue(existing.caseId === current.caseId && isDeepStrictEqual(entry.event, event), register.conflictCode);
  if (confirming)
    return confirmRegisterEntry(context, {
      entry,
      caseApplied,
      effect,
      targetSetDigest,
      resultingRevision,
      appliedDigest,
    });

  const {
    commandId,
    payload: { receipt: request },
  } = cmd;
  requireValue(request.status === 'APPLIED', 'APPLICATION_STATUS_UNAVAILABLE', 422);
  const receipt = verifyAppliedReceipt(decision, request, {
    effectId: effect.effectId,
    targetId: target.targetId,
    ownerNodeId,
    ownerEpoch,
    resultingRevision,
  });
  if (entry) {
    requireValue(caseApplied, 'APPLICATION_HEAD_STALE');
    return recordedReceipt(get, entry.receiptId, receipt);
  }
  requireValue(
    (register.open?.(effect, current) ?? true) &&
      outbox.applicationState === 'PENDING' &&
      status.effectStatus === 'PENDING' &&
      isDeepStrictEqual(status.pendingTargetIds, [current.caseId]) &&
      current.caseRevision === String(issuedRevision) &&
      current.caseDigest === issuedDigest,
    'TARGET_REVISION_STALE',
  );
  for (const ref of receipt.evidenceRefs) verifyEvidence(ref);
  recordActor();
  save(kind, entryId, 1, {
    event,
    receiptId: commandId,
    ownerNodeId,
    ownerEpoch,
    appliedByPersonId: actor.personId,
    appliedAt: now,
    caseRevision: resultingRevision,
    caseDigest: appliedDigest,
  });
  change(event, patch);
  return save('application-receipts', commandId, 1, receipt);
}
