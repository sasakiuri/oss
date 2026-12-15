// SPDX-License-Identifier: MIT
// @ts-check
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, resourceRef } from '../../wire.mjs';

function check(value, code) {
  if (!value) throw new ApiError(409, code);
}

export function entryOrder(decision, outbox, effectId) {
  const input = outbox.entryInputs?.find((i) => i.effectId === effectId);
  const effect = decision.proposal.effects.find((e) => e.effectId === effectId);
  check(input && effect?.kind === 'SET_ENTRY_STATUS', 'ENTRY_APPLICATION_MISMATCH');
  return {
    decisionId: decision.decisionId,
    decisionRevision: decision.decisionRevision,
    proposalDigest: decision.proposal.proposalDigest,
    targetSetDigest: digest(decision.proposal.affectedTargets),
    input,
    expectedRevision: effect.target.expectedRevision,
    status: effect.payload.status,
  };
}

export function verifyEntryReport({ order, edition, row, previous, venues }) {
  const { input } = order;
  const receipt = row.decisionApplication;
  check(
    input.entryId === row.entryId &&
      input.venueId === edition.venueId &&
      input.scopeId === edition.scopeId &&
      input.sourceEpoch === edition.sourceEpoch &&
      isDeepStrictEqual(input.resultOwner, edition.resultOwner) &&
      receipt.ownerNodeId === input.resultOwner.nodeId &&
      receipt.ownerEpoch === input.resultOwner.epoch &&
      receipt.effectId === input.effectId &&
      receipt.targetId === input.entryId &&
      receipt.decisionId === order.decisionId &&
      receipt.decisionRevision === order.decisionRevision &&
      receipt.proposalDigest === order.proposalDigest &&
      receipt.targetSetDigest === order.targetSetDigest &&
      !receipt.manualReconciliation &&
      !receipt.officeCopyInspection,
    'ENTRY_APPLICATION_MISMATCH',
  );
  if (previous?.revision === receipt.applicationRevision) {
    check(
      isDeepStrictEqual(previous.receipt, receipt) &&
        previous.resultRevisionId === row.resultRevisionId &&
        venues.matchesEntry(input, previous.resultRevisionId, previous.submissionId),
      'APPLICATION_RECEIPT_CONFLICT',
    );
    return false;
  }
  check(
    previous?.status !== 'APPLIED' && receipt.applicationRevision === String(BigInt(previous?.revision ?? '0') + 1n),
    'APPLICATION_REVISION_STALE',
  );
  check(
    venues.matchesEntry(input, row.resultRevisionId) && venues.heldEntryThrough(input, edition.previousSubmissionId),
    'TARGET_REVISION_STALE',
  );
  const applied = receipt.status === 'APPLIED';
  check(
    applied
      ? receipt.resultingRevision === edition.sourceRevision &&
          row.resultRevisionId !== input.resultRevisionId &&
          row.qualification?.status === order.status &&
          receipt.evidenceRefs.some((r) => r.digest === row.qualification.sourceDigest)
      : receipt.resultingRevision === null && row.resultRevisionId === input.resultRevisionId,
    'ENTRY_OUTCOME_MISMATCH',
  );
  check(
    receipt.evidenceRefs.every((ref) => edition.artifactRefs.some((artifact) => artifact.digest === ref.digest)),
    'ENTRY_APPLICATION_EVIDENCE_MISSING',
  );
  return true;
}

// Both the accepted edition and its receipt are recorded in the caller's transaction.
export function recordEntryApplication({ edition, row, decision, status, outbox, venues, read, save }) {
  const receipt = row.decisionApplication;
  const { decisionId } = decision;
  const order = entryOrder(decision, outbox, receipt.effectId);
  const last = outbox.entryReceipts[receipt.effectId];
  const previous = last && { ...last, receipt: read('application-receipts', last.id) };
  if (!verifyEntryReport({ order, edition, row, previous, venues })) return;
  const id = randomUUID();
  save('application-receipts', id, 1, receipt);
  const entryReceipts = {
    ...outbox.entryReceipts,
    [receipt.effectId]: {
      id,
      status: receipt.status,
      revision: receipt.applicationRevision,
      submissionId: edition.submissionId,
      resultRevisionId: row.resultRevisionId,
    },
  };
  const pending = outbox.entryInputs
    .filter((i) => entryReceipts[i.effectId]?.status !== 'APPLIED')
    .map((i) => i.entryId);
  const state = pending.length < outbox.entryInputs.length ? 'PARTIALLY_APPLIED' : 'PENDING';
  save('decision-outbox', decisionId, null, { ...outbox, entryReceipts, applicationState: state });
  const next = String(BigInt(status.statusRevision) + 1n);
  save('decision-status', decisionId, next, {
    ...status,
    statusRevision: next,
    effectStatus: state,
    pendingTargetIds: pending,
  });
}

export function confirmEntryApplications({
  cmd,
  decision,
  current,
  status,
  outbox,
  venueResults,
  save,
  recordActor,
  db,
}) {
  const { decisionId, proposal } = decision;
  check(cmd.operation === 'ConfirmDecisionApplication', 'VENUE_SUBMISSION_REQUIRED');
  check(cmd.payload.targetSetDigest === digest(proposal.affectedTargets), 'TARGET_SET_MISMATCH');
  check(current.caseRevision === String(BigInt(proposal.expectedCaseRevision) + 1n), 'APPLICATION_HEAD_STALE');
  const ids = proposal.effects.map((e) => outbox.entryReceipts[e.effectId]?.id);
  check(
    !status.pendingTargetIds.length &&
      ids.every(Boolean) &&
      isDeepStrictEqual([...ids].sort(), [...cmd.payload.receiptIds].sort()),
    'APPLICATION_RECEIPT_SET_MISMATCH',
  );
  check(venueResults.applicationsCurrent(outbox), 'APPLICATION_HEAD_STALE');
  if (
    status.effectStatus === 'APPLIED' &&
    outbox.applicationState === 'APPLIED' &&
    isDeepStrictEqual(outbox.applicationReceiptIds, ids)
  )
    return resourceRef('decision-status', decisionId);
  check(
    status.effectStatus === 'PARTIALLY_APPLIED' && outbox.applicationState === status.effectStatus,
    'APPLICATION_STATUS_STALE',
  );
  recordActor();
  const head = db
    .prepare(
      "SELECT CAST(MAX(version) AS TEXT) AS n FROM procedure_records WHERE workspace=? AND kind='decision-outbox' AND id=?",
    )
    .get(cmd.workspaceId, decisionId);
  save('decision-outbox', decisionId, BigInt(head.n) + 1n, {
    ...outbox,
    applicationState: 'APPLIED',
    applicationReceiptIds: ids,
  });
  const next = String(BigInt(status.statusRevision) + 1n);
  return save('decision-status', decisionId, next, { ...status, statusRevision: next, effectStatus: 'APPLIED' });
}
