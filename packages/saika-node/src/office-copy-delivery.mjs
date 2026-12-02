// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { authorityPayloadDigest as digest, isAdoptedRuleRef } from './procedure-validation.mjs';
import { ApiError } from './wire.mjs';

export function checkOfficeCopyDelivery(proposal, policy, manifest, now) {
  for (const effect of proposal.effects) {
    const change = effect.payload.officeCopyDelivery;
    if (!change) continue;
    const { changeDigest, ...details } = change;
    if (
      proposal.effects.length !== 1 ||
      proposal.affectedTargets.length !== 1 ||
      effect.target.targetKind !== 'PROCEDURE' ||
      effect.target.targetId !== proposal.caseId ||
      !isDeepStrictEqual(effect.target, proposal.affectedTargets[0]) ||
      !isDeepStrictEqual(policy.officeCopyDeliveryRule, change.ruleRef) ||
      !isAdoptedRuleRef(manifest, change.ruleRef) ||
      !proposal.ruleRefs.some((rule) => isDeepStrictEqual(rule, change.ruleRef)) ||
      !policy.ruleRefs.some((rule) => isDeepStrictEqual(rule, change.ruleRef))
    )
      throw new ApiError(409, 'OFFICE_COPY_DELIVERY_NOT_AUTHORIZED');
    if (
      changeDigest !== digest({ scope: proposal.scope, ...details }) ||
      ![change.fromDesk, change.toDesk, change.impact, change.recheckCondition].every((text) => text.trim()) ||
      change.fromDesk.trim() === change.toDesk.trim() ||
      !(Date.parse(change.validFrom) < Date.parse(change.validUntil) && now < Date.parse(change.validUntil))
    )
      throw new ApiError(409, 'OFFICE_COPY_DELIVERY_CHANGE_INVALID');
  }
}

export function officeCopyDeliveryState(change, status, now) {
  if (now >= Date.parse(change.validUntil)) return 'EXPIRED';
  if (status.currentHeadId !== status.decisionId || status.reviewStatus !== 'CURRENT' || status.stayedEffectIds.length)
    return 'REVIEW_REQUIRED';
  if (now < Date.parse(change.validFrom)) return 'SCHEDULED';
  return status.noticeState === 'RECIPIENTS_CONFIRMED' ? 'WITHIN_APPROVED_PERIOD' : 'AWAITING_NOTICE';
}
