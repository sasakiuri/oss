// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { requireValue, resourceRef } from '../../wire.mjs';

import { checkManualReconciliation } from './manual-reconciliation.mjs';
import { checkAppliedPapers, checkPapersBeforeApplication } from './paper-extensions.mjs';
import { requireNextApplicationRevision, requireReceiptSet } from './procedure-case.mjs';

const records = `FROM procedure_records WHERE workspace=? AND case_id=? AND kind='application-receipts'
    AND json_extract(record,'$.decisionId')=?`;

/**
 * Check the immutable receipt before looking up a replay or advancing this effect.
 * @param {import('@sasakiuri/saika-protocol/v3').ApplicationReceipt} receipt
 */
function checkManualReceipt(context, receipt) {
  const { cmd, db, current, decision, policy, verifyEvidence } = context;
  const { effects, proposalDigest } = decision.proposal;
  const manualEffect = effects.find((e) => e.effectId === receipt.effectId && e.kind === 'MANUAL_OUTCOME_ONLY');
  requireValue(manualEffect, 'APPLICATION_RECEIPT_MISMATCH');
  const target = manualEffect.target;
  requireValue(
    receipt.proposalDigest === proposalDigest &&
      receipt.targetId === target.targetId &&
      receipt.ownerNodeId === target.ownerNodeId &&
      receipt.ownerEpoch === target.ownerEpoch,
    'APPLICATION_RECEIPT_MISMATCH',
  );
  if (receipt.status === 'APPLIED') {
    requireValue(receipt.resultingRevision === current.caseRevision, 'APPLICATION_RECEIPT_MISMATCH');
    const { observed, served } = checkManualReconciliation(context, receipt);
    checkAppliedPapers({ cmd, db, decision, effect: manualEffect, policy, receipt, observed, verifyEvidence }, served);
  } else
    requireValue(receipt.resultingRevision === null && !receipt.manualReconciliation, 'APPLICATION_RECEIPT_MISMATCH');
}

/**
 * Confirmation must return receipt IDs in proposal order, including any associated run change.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string[]} keys
 * @param {import('@sasakiuri/saika-protocol/v3').DecisionEffect[]} effects
 * @param {string[]} expectedIds
 */
function appliedReceiptIds(db, keys, effects, expectedIds) {
  const applied = db
    .prepare(
      `SELECT id,json_extract(record,'$.effectId') AS effectId ${records}
    AND json_extract(record,'$.status')='APPLIED'`,
    )
    .all(...keys);
  const byEffect = new Map(applied.map(({ id, effectId }) => [effectId, id]));
  const receiptIds = effects.map((effect) => byEffect.get(effect.effectId));
  requireReceiptSet(receiptIds, expectedIds);
  return receiptIds;
}

/**
 * @param {{issuedRevision: bigint, issuedDigest: string, confirming: boolean, pendingTargets: string[]}} state
 */
export function applyManualOutcome(context, state) {
  const { issuedRevision, issuedDigest, confirming, pendingTargets } = state;
  const { db, cmd, decision, current, status, outbox, get, save, verifyEvidence, recordActor } = context;
  const { decisionId, proposal } = decision;
  requireValue(
    current.caseRevision === String(issuedRevision) && current.caseDigest === issuedDigest,
    confirming ? 'APPLICATION_HEAD_STALE' : 'TARGET_REVISION_STALE',
  );
  const keys = [cmd.workspaceId, current.caseId, decisionId];
  checkPapersBeforeApplication({ cmd, db, decision, confirming, get });
  if (confirming) return appliedReceiptIds(db, keys, proposal.effects, cmd.payload.receiptIds);

  const receipt = cmd.payload.receipt;
  checkManualReceipt(context, receipt);
  const effectRecords = records + " AND json_extract(record,'$.effectId')=?";
  const key = [...keys, receipt.effectId];
  const existing = db
    .prepare(`SELECT id, record ${effectRecords} AND json_extract(record,'$.applicationRevision')=?`)
    .get(...key, receipt.applicationRevision);
  if (existing) {
    requireValue(isDeepStrictEqual(JSON.parse(existing.record), receipt), 'APPLICATION_RECEIPT_CONFLICT');
    return resourceRef('application-receipts', existing.id);
  }
  const last = db
    .prepare(
      `SELECT json_extract(record,'$.applicationRevision') AS revision,
    json_extract(record,'$.status') AS status ${effectRecords} ORDER BY rowid DESC LIMIT 1`,
    )
    .get(...key);
  requireNextApplicationRevision(last, receipt.applicationRevision);
  requireValue(
    status.effectStatus === 'MANUAL_RECONCILIATION_REQUIRED' &&
      outbox.applicationState === status.effectStatus &&
      isDeepStrictEqual(status.pendingTargetIds, pendingTargets),
    'APPLICATION_STATUS_STALE',
  );
  for (const ref of receipt.evidenceRefs) verifyEvidence(ref);
  recordActor();
  return save('application-receipts', cmd.commandId, 1, receipt);
}
