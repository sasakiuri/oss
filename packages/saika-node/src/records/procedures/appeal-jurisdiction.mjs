// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Appeal jurisdiction: the review an appeal case is under, its admission and the effects it may decide.
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest, containsScope } from '../../procedure-validation.mjs';
import { resolveIssuedRemedy, resolveManifestPolicy } from '../../rule-manifest.mjs';
import { ApiError, requireValue } from '../../wire.mjs';
import { citedAtFreeze } from '../cases/case-entries.mjs';
import { releasedRuling } from '../cases/remand-orders.mjs';

import { checkAdmissionReview } from './appeal-admission.mjs';
import { checkRemandProposal } from './appeal-remand.mjs';
import { assignedCase, hasDecisionBasis, requireRecord, requiresExternalClassification } from './procedure-case.mjs';
import { availableOnAppeal } from './procedure-functions.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/** The appeal review as recorded with a decision and shown at the desk. */
export function appealInformation({ review, correctionAuthority, standing, automaticStay }) {
  return { ...review, correctionAuthority, standing, automaticStay };
}

function finalityProposal(proposal, { current, finalityReview, appeal }) {
  const effect = proposal.effects[0];
  return (
    finalityReview &&
    proposal.effects.length === 1 &&
    effect.kind === 'SET_ADMISSIBILITY' &&
    effect.payload.caseId === current.caseId &&
    effect.payload.status === 'INADMISSIBLE' &&
    !effect.payload.admissionReview &&
    effect.payload.deadlineDispositionId === null &&
    hasDecisionBasis(proposal) &&
    proposal.ruleRefs.some((ref) => appeal.review.finalityRuleRefs.some((rule) => isDeepStrictEqual(rule, ref)))
  );
}

/** @param {DeliberationStore} store */
export function checkCaseEffect(store, w, ctx, proposal) {
  if (requiresExternalClassification(ctx.current, proposal))
    throw new ApiError(
      409,
      'EXTERNAL_CLASSIFICATION_REQUIRED',
      'Refer the request to the classification authority. File its written determination as external decision evidence.',
    );
  if (ctx.appealMerits) {
    requireValue(hasDecisionBasis(proposal), 'DECISION_BASIS_REQUIRED');
    checkRemandProposal(ctx, proposal, (hash) => citedAtFreeze(store.db, w, ctx.current, proposal, hash));
  } else if (ctx.ordinaryAdmission) {
    const [effect] = proposal.effects;
    requireValue(
      proposal.effects.length === 1 && effect.kind === 'SET_ADMISSIBILITY' && hasDecisionBasis(proposal),
      'EFFECT_UNAVAILABLE',
    );
    checkAdmissionReview(effect.payload, ctx.current, ctx.appeal, (hash) =>
      citedAtFreeze(store.db, w, ctx.current, proposal, hash),
    );
  } else if (ctx.appeal) requireValue(finalityProposal(proposal, ctx), 'EFFECT_UNAVAILABLE');
}

/** @param {DeliberationStore} store */
export function appealBasis(store, w, actor, current) {
  const row =
    current.appealedDecisionId &&
    store.db
      .prepare(
        `SELECT d.case_id,d.record,json_extract(r.record,'$.receiptNumber') AS receiptNumber FROM procedure_records d
    JOIN case_receipts r ON r.workspace=d.workspace AND r.case_id=d.case_id
    WHERE d.workspace=? AND r.meet_id=? AND d.kind='decisions' AND d.id=?`,
      )
      .get(w, actor.meetId, current.appealedDecisionId);
  requireValue(row && actor.caseIds.includes(row.case_id), 'APPEAL_TARGET_REVIEW_REQUIRED');
  const original = JSON.parse(/** @type {string} */ (row.record));
  requireValue(containsScope(original.proposal.scope, current.scope), 'APPEAL_SCOPE_REVIEW_REQUIRED');
  const { manifest, bundle, remedy } = resolveIssuedRemedy(store.db, w, actor.meetId, original);
  const authority =
    remedy && manifest.authorityPolicyPins.find((pin) => pin.policyId === remedy.admissibilityAuthorityPolicyId);
  requireValue(authority && containsScope(remedy.scope, current.scope), 'APPEAL_PROCEDURE_UNAVAILABLE');
  const deadlinePolicy = bundle.deadlinePolicies.find((policy) => policy.policyId === remedy.deadlinePolicyId) ?? null;
  requireValue(!remedy.deadlinePolicyId || deadlinePolicy, 'APPEAL_PROCEDURE_UNAVAILABLE');
  let correctionAuthority = null;
  if (remedy.correctionAuthorityPolicyId) {
    const correction = resolveManifestPolicy(store.db, w, actor.meetId, manifest, remedy.correctionAuthorityPolicyId);
    requireValue(containsScope(correction.scope, current.scope), 'APPEAL_PROCEDURE_UNAVAILABLE');
    const { policyId, policyRevision, authorityRoles } = correction;
    correctionAuthority = { policyId, policyRevision, authorityRoles };
  }
  const originalStatus = requireRecord(store, w, 'decision-status', original.decisionId).value;
  const sourceCase = assignedCase(store, w, actor, row.case_id).current;
  return {
    authority,
    original,
    remandRule: remedy.remandRule,
    meritsPin: manifest.authorityPolicyPins.find((pin) => pin.policyId === remedy.meritsAuthorityPolicyId),
    rehearingPin: manifest.authorityPolicyPins.find((pin) => pin.policyId === remedy.remandRule?.rehearingPolicyId),
    rehearingPolicy:
      remedy.remandRule &&
      resolveManifestPolicy(store.db, w, actor.meetId, manifest, remedy.remandRule.rehearingPolicyId),
    sourceCurrent:
      sourceCase.decisionHeadId === original.decisionId &&
      originalStatus.currentHeadId === original.decisionId &&
      ['CURRENT', 'UNDER_APPEAL'].includes(originalStatus.reviewStatus),
    feePolicyRef: remedy.feePolicyRef,
    source: { caseId: row.case_id, receiptNumber: row.receiptNumber, deadlinePolicy },
    correctionAuthority,
    standing: remedy.standing,
    automaticStay: remedy.automaticStay,
    review: {
      decisionId: original.decisionId,
      decisionRevision: original.decisionRevision,
      issuedManifestDigest: original.proposal.ruleManifestDigest,
      appealPolicyId: remedy.policyId,
      admissibilityAuthorityPolicyId: authority.policyId,
      ordinaryAppealAllowed: remedy.ordinaryAppealAllowed,
      finalityRuleRefs: remedy.finalityRuleRefs,
    },
  };
}

/** @param {DeliberationStore} store */
export function confirmedAdmission(store, w, current) {
  if (current.caseKind !== 'APPEAL' || current.admissibility !== 'ADMISSIBLE') return null;
  const id = current.appealAdmissionDecisionId ?? current.decisionHeadId;
  if (!id || !releasedRuling(store.db, w, id)) return null;
  const { caseId, value } = requireRecord(store, w, 'decisions', id);
  const [effect] = value.proposal.effects;
  return caseId === current.caseId &&
    value.recordOrigin === 'NATIVE_ISSUANCE' &&
    effect.kind === 'SET_ADMISSIBILITY' &&
    effect.payload.status === 'ADMISSIBLE' &&
    effect.payload.admissionReview &&
    value.appealReview?.decisionId === current.appealedDecisionId
    ? id
    : null;
}

/**
 * The review an appeal case is under for `operation` under the routed `policy`: its basis (`appeal`, null for other
 * cases), whether it is a finality review or an ordinary admission, and whether an admitted appeal is before its
 * merits authority (`appealMerits`, with the released admission in `admissionId`).
 * @param {DeliberationStore} store
 */
export function appealReview(store, w, actor, current, operation, route, policy) {
  const appeal = current.caseKind === 'APPEAL' ? appealBasis(store, w, actor, current) : null;
  const meritsRoute =
    appeal?.remandRule && (current.appealAdmissionDecisionId || (operation === 'RouteCase' && current.decisionHeadId));
  const admissionId = meritsRoute && confirmedAdmission(store, w, current);
  const appealMerits = Boolean(meritsRoute && admissionId && appeal.sourceCurrent);
  if (meritsRoute) requireValue(appealMerits, 'APPEAL_MERITS_HANDOFF_REQUIRED');
  const finalityReview = Boolean(
    appeal &&
    !appeal.review.ordinaryAppealAllowed &&
    appeal.review.finalityRuleRefs.length &&
    isDeepStrictEqual(route?.appealReview, appeal.review) &&
    ['PANEL', 'INDIVIDUAL'].includes(policy.method) &&
    policy.permittedEffectKinds.includes('SET_ADMISSIBILITY'),
  );
  const ordinaryAdmission = Boolean(
    appeal?.review.ordinaryAppealAllowed &&
    isDeepStrictEqual(route?.appealReview, appeal.review) &&
    policy.decisionKind === 'APPEAL' &&
    ['PANEL', 'INDIVIDUAL'].includes(policy.method) &&
    policy.permittedEffectKinds.includes('SET_ADMISSIBILITY'),
  );
  return { current, appeal, finalityReview, ordinaryAdmission, appealMerits, admissionId };
}

/** The routed policy is the appeal's admissibility or merits authority, and `operation` is open under the review. */
export function checkAppealJurisdiction(review, policy, operation) {
  const { appeal, appealMerits } = review;
  const authority = appealMerits ? appeal.meritsPin : appeal.authority;
  requireValue(
    authority?.policyId === policy.policyId && authority?.policyDigest === digest(policy),
    'APPEAL_JURISDICTION_MISMATCH',
  );
  requireValue(availableOnAppeal(operation, review), 'APPEAL_ADMISSIBILITY_REVIEW_REQUIRED');
}
