// SPDX-License-Identifier: MIT
// @ts-check
// The procedure context of an official's command or read on one case: the case, its routing, the adopted policy
// and rule edition, the appeal review, a reserved rehearing and the official's mandate.

import { authorityPayloadDigest as digest, containsScope } from '../../procedure-validation.mjs';
import { resolveRecordedProcedure } from '../../rule-manifest.mjs';
import { requireValue } from '../../wire.mjs';
import { filedRemand, releasedRemand } from '../cases/remand-orders.mjs';

import { appealReview, checkAppealJurisdiction } from './appeal-jurisdiction.mjs';
import { assignedCase, currentRouting } from './procedure-case.mjs';
import { availableUnder } from './procedure-functions.mjs';
import { mandated } from './procedure-mandates.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/** Whether the case is admitted for a hearing, or is under an appeal review that decides its admission. */
export function hearingEligible({ current, finalityReview, ordinaryAdmission }) {
  return (
    current.admissibility === 'ADMISSIBLE' ||
    ((finalityReview || ordinaryAdmission) && current.admissibility === 'UNDECIDED')
  );
}

/**
 * @typedef {object} ProcedureContext An official's command or read on one case, after its checks.
 * @property {any} current The case as projected (receipt, entries and procedure revisions).
 * @property {string} owner The principal that filed the case; its uploads hold the filed papers.
 * @property {any} manifest The rule edition of the routing (or `RouteCase`'s chosen policy).
 * @property {any} policy The authority policy.
 * @property {any} bundle The procedure bundle of the edition.
 * @property {any} route The current routing, or null for `RouteCase`.
 * @property {any} appeal The appeal basis (appeal-jurisdiction.mjs), or null for other cases.
 * @property {boolean} finalityReview The appeal is reviewed for finality only.
 * @property {boolean} ordinaryAdmission The appeal is reviewed for admission to an ordinary hearing.
 * @property {boolean} appealMerits The admitted appeal is before its merits authority.
 * @property {string | null | undefined} admissionId The released admission of an appeal before its merits authority.
 * @property {any} remand The reserved rehearing order of a remitted case, if any.
 */
/**
 * Checks an official's mandate for `operation` on a case and returns its procedure context. `operation` is a
 * procedure function, ReadCase, or null for reading procedure records; `recordedRead` reads a filed disposition
 * under the edition its routing recorded.
 * @param {DeliberationStore} store
 * @returns {ProcedureContext}
 */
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
