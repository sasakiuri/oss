// SPDX-License-Identifier: MIT
// The procedure context of an official's command or read on one case: the case, its routing, the adopted policy
// and rule edition, the appeal review, a reserved rehearing and the official's mandate.

import { authorityPayloadDigest as digest, containsScope } from '../../procedure-validation.mjs';
import { resolveRecordedProcedure } from '../../rule-manifest.mjs';
import { requireValue } from '../../wire.mjs';

import { appealReview, checkAppealJurisdiction } from './appeal-jurisdiction.mjs';
import { filedRemand, releasedRemand } from './appeal-remand.mjs';
import { assignedCase, currentRouting } from './procedure-case.mjs';
import { availableUnder } from './procedure-functions.mjs';
import { mandated } from './procedure-mandates.mjs';

/** Whether the case is admitted for a hearing, or is under an appeal review that decides its admission. */
export function hearingEligible({ current, finalityReview, ordinaryAdmission }) {
  return (
    current.admissibility === 'ADMISSIBLE' ||
    ((finalityReview || ordinaryAdmission) && current.admissibility === 'UNDECIDED')
  );
}

export function procedureContext(store, w, actor, id, operation, policyId, recordedRead = false) {
  const ctx = assignedCase(store, w, actor, id);
  const route = operation === 'RouteCase' ? null : currentRouting(store, w, id);
  const { manifest, policy, bundle } = recordedRead
    ? resolveRecordedProcedure(store.db, w, actor.meetId, route)
    : store.resolvePolicy(w, actor.meetId, policyId ?? route.policyId);
  const review = appealReview(store, w, actor, ctx.current, operation, route, policy);
  const { appeal, finalityReview, ordinaryAdmission, appealMerits, admissionId } = review;
  const remand = ctx.current.remandDecisionId && filedRemand(store.db, w, id);
  if (remand)
    requireValue(
      remand.policyPin.policyId === policy.policyId &&
        remand.policyPin.policyDigest === digest(policy) &&
        releasedRemand(store.db, w, remand),
      'REMAND_HEARING_AUTHORITY_REQUIRED',
    );
  if (appeal) checkAppealJurisdiction(review, policy, operation);
  requireValue(
    manifest.activation === 'VERIFIED_FOR_EVENT' &&
      containsScope(policy.scope, ctx.current.scope) &&
      containsScope(manifest.scope, ctx.current.scope) &&
      containsScope(bundle.scope, ctx.current.scope) &&
      (appeal || policy.decisionKind === ctx.current.caseKind) &&
      availableUnder(operation, policy.method),
    'JURISDICTION_MISMATCH',
  );
  if (route)
    requireValue(
      route.manifestDigest === digest(manifest) && route.policyRevision === policy.policyRevision,
      'ROUTING_STALE',
    );
  requireValue(mandated(store, w, actor.personId, ctx.current.scope, policy, operation), 'MANDATE_REQUIRED', 403);
  return {
    ...ctx,
    manifest,
    policy,
    bundle,
    route,
    appeal,
    finalityReview,
    ordinaryAdmission,
    appealMerits,
    admissionId,
    remand,
  };
}
