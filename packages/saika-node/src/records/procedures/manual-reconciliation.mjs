// SPDX-License-Identifier: Apache-2.0
// @ts-check

import { requireValue } from '../../wire.mjs';
import { isServed } from '../cases/procedure-records.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';

/**
 * @typedef {Pick<import('@sasakiuri/saika-protocol/v3').DecisionStatus, 'noticeIds'|'noticeState'>} ServiceStatus
 * @typedef {{
 *   (kind: 'decision-notice-policy', id: string): { recipientsKnown: boolean, requiredRecipients: string[] },
 *   (kind: 'notices', id: string): import('@sasakiuri/saika-protocol/v3').NoticeRecord
 * }} ReadNotice
 */

/**
 * The current notice status alone does not establish service at the time of the observation.
 * @param {ReadNotice} get
 * @param {string} decisionId
 * @param {ServiceStatus} status
 * @param {string} observedKey
 */
function servedBy(get, decisionId, status, observedKey) {
  const pin = get('decision-notice-policy', decisionId);
  const received = new Set(
    status.noticeIds.flatMap((id) => {
      const sent = get('notices', id);
      if (!('service' in sent) || sent.service?.event !== 'RECEIVED' || !sent.fact.occurredAt) return [];
      return utcInstantKey(sent.fact.occurredAt) <= observedKey ? sent.recipientRefs : [];
    }),
  );
  return isServed(status) && pin.recipientsKnown && pin.requiredRecipients.every((id) => received.has(id));
}

/**
 * Paper checks consume a millisecond timestamp. Keep the full precision of the
 * attestation for service and issuance, and read notices only if a paper requires it.
 * @param {{ actor: {personId:string}, decision: {decisionId:string, issuedAt: {recordedAt:string}},
 *   now: string, status: ServiceStatus, get: ReadNotice }} context
 * @param {Pick<import('@sasakiuri/saika-protocol/v3').ApplicationReceipt, 'manualReconciliation'|'evidenceRefs'>} receipt
 */
export function checkManualReconciliation({ actor, decision, now, status, get }, receipt) {
  const attestation = receipt.manualReconciliation;
  const observed = Date.parse(attestation?.observedAt);
  const observedKey = Number.isFinite(observed) && utcInstantKey(attestation.observedAt);
  requireValue(
    attestation &&
      attestation.personId === actor.personId &&
      attestation.statement.trim() &&
      observedKey &&
      observedKey >= utcInstantKey(decision.issuedAt.recordedAt) &&
      observedKey <= utcInstantKey(now) &&
      receipt.evidenceRefs.length,
    'MANUAL_RECONCILIATION_PROOF_REQUIRED',
    422,
  );
  return { observed, served: () => servedBy(get, decision.decisionId, status, observedKey) };
}
