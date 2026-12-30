// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest, citesAdoptedRule } from '../../procedure-validation.mjs';
import { ApiError } from '../../wire.mjs';
import { citedAtFreeze } from '../cases/case-entries.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';
import { isCurrentDecision, isServed, isUnstayed } from '../cases/procedure-records.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';

/** `excluded` names the papers that may not accompany the copy delivery change on its effect. */
export function checkOfficeCopyDelivery(proposal, policy, manifest, now, excluded, db, workspace, current) {
  for (const effect of proposal.effects) {
    const change = effect.payload.officeCopyDelivery;
    if (!change) continue;
    const at = utcInstantKey(new Date(now).toISOString());
    const { changeDigest, ...details } = change;
    if (
      proposal.effects.length !== 1 ||
      excluded.some((key) => effect.payload[key]) ||
      proposal.affectedTargets.length !== 1 ||
      effect.target.targetKind !== 'PROCEDURE' ||
      effect.target.targetId !== proposal.caseId ||
      !isDeepStrictEqual(effect.target, proposal.affectedTargets[0]) ||
      !isDeepStrictEqual(policy.officeCopyDeliveryRule, change.ruleRef) ||
      !citesAdoptedRule(manifest, policy, change.ruleRef) ||
      !proposal.ruleRefs.some((rule) => isDeepStrictEqual(rule, change.ruleRef))
    )
      throw new ApiError(409, 'OFFICE_COPY_DELIVERY_NOT_AUTHORIZED');
    if (
      changeDigest !== digest({ scope: proposal.scope, ...details }) ||
      ![change.fromDesk, change.toDesk, change.impact, change.recheckCondition].every((text) => text.trim()) ||
      change.fromDesk.trim() === change.toDesk.trim() ||
      !Number.isFinite(Date.parse(change.validFrom)) ||
      !Number.isFinite(Date.parse(change.validUntil)) ||
      utcInstantKey(change.validFrom) >= utcInstantKey(change.validUntil) ||
      at >= utcInstantKey(change.validUntil)
    )
      throw new ApiError(409, 'OFFICE_COPY_DELIVERY_CHANGE_INVALID');
    const condition = change.correction;
    if (
      condition &&
      (condition.workOrderCaseId === proposal.caseId ||
        at > utcInstantKey(condition.dueAt) ||
        utcInstantKey(condition.dueAt) > utcInstantKey(change.validUntil) ||
        !effect.payload.evidenceRefs.some((r) => r.kind === 'DOCUMENT' && r.digest === condition.findingDigest) ||
        !citedAtFreeze(db, workspace, current, proposal, condition.findingDigest))
    )
      throw new ApiError(409, 'OFFICE_COPY_FINDING_REQUIRED');
  }
}

export function officeCopyDeliveryState(change, status, now, inspectedAt) {
  const current = utcInstantKey(new Date(now).toISOString());
  if (current >= utcInstantKey(change.validUntil)) return 'EXPIRED';
  if (!isCurrentDecision(status, status.decisionId) || !isUnstayed(status)) return 'REVIEW_REQUIRED';
  if (change.correction && !(inspectedAt <= now))
    return current > utcInstantKey(change.correction.dueAt) ? 'CORRECTION_OVERDUE' : 'CORRECTION_REQUIRED';
  if (current < utcInstantKey(change.validFrom)) return 'SCHEDULED';
  return isServed(status) ? 'WITHIN_APPROVED_PERIOD' : 'AWAITING_NOTICE';
}

export function officeCopyInspectionTime(db, workspace, decision) {
  const row = db
    .prepare(
      `
    SELECT entered_at AS recorded
    FROM procedure_records WHERE workspace=? AND case_id=? AND kind='application-receipts'
    AND json_extract(record,'$.decisionId')=? AND json_extract(record,'$.effectId')=?
    AND json_extract(record,'$.status')='STORED' AND json_type(record,'$.officeCopyInspection')='object'
    ORDER BY rowid LIMIT 1`,
    )
    .get(workspace, decision.proposal.caseId, decision.decisionId, decision.proposal.effects[0].effectId);
  return row && Date.parse(row.recorded);
}

export function verifyOfficeCopyInspection(db, blobs, workspace, actor, decision, receipt, now) {
  const condition = decision.proposal.effects[0].payload.officeCopyDelivery?.correction;
  const inspection = receipt.officeCopyInspection;
  if (
    !condition ||
    receipt.status !== 'STORED' ||
    decision.recordOrigin !== 'NATIVE_ISSUANCE' ||
    inspection.verifiedByPersonId !== actor.personId
  )
    throw new ApiError(409, 'OFFICE_COPY_INSPECTION_NOT_AUTHORIZED');
  const row = filedReceipt(db, workspace, condition.workOrderCaseId);
  const order = row && JSON.parse(row.record);
  const observed = utcInstantKey(inspection.verifiedAt);
  const recorded = utcInstantKey(now);
  const sourceDigests = [condition.findingDigest, digest(decision), inspection.completionDigest];
  const cites = (refs, digest) => refs.some((ref) => ref.kind === 'DOCUMENT' && ref.digest === digest);
  if (
    !order ||
    order.enteredByPersonId !== condition.responsiblePersonId ||
    !isDeepStrictEqual(order.scope, decision.proposal.scope) ||
    utcInstantKey(order.enteredAt) < utcInstantKey(decision.issuedAt.recordedAt) ||
    utcInstantKey(order.enteredAt) > observed ||
    observed > recorded ||
    recorded > utcInstantKey(condition.dueAt) ||
    new Set([...sourceDigests, inspection.verificationDigest]).size !== 4 ||
    !sourceDigests.every((hash) => cites(order.evidenceRefs, hash)) ||
    !cites(receipt.evidenceRefs, inspection.completionDigest) ||
    !cites(receipt.evidenceRefs, inspection.verificationDigest)
  )
    throw new ApiError(409, 'OFFICE_COPY_CORRECTION_PROOF_REQUIRED');
  for (const hash of sourceDigests) blobs.content(workspace, row.owner, hash, order.scope);
}
