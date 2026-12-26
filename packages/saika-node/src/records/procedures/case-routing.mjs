// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Routing a case, linking cases, and referring or closing a case.
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { requireValue, resourceRef } from '../../wire.mjs';

import { recordCaseDisposition } from './case-disposition.mjs';
import {
  changeCase,
  currentRouting,
  distinct,
  hasOpenAppeal,
  recordCommand,
  requireRecord,
  sameIds,
  saveNextRecord,
  unresolvedConflict,
} from './procedure-case.mjs';
import { procedureContext } from './procedure-context.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/** The routing pin a desk offers for a policy of the current rule edition. */
export function routingPin(manifest, policy) {
  return { manifestDigest: digest(manifest), policyRevision: policy.policyRevision };
}

/**
 * ReferToExternalAuthority and CloseProcedureCase.
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'ReferToExternalAuthority'|'CloseProcedureCase'>} c
 */
export function disposeCase(store, c) {
  const { w, actor, cmd, commandId, id, ctx, get } = c;
  const { current, policy, bundle } = ctx;
  const patch = recordCaseDisposition({
    venueResults: store.venueResults,
    cmd,
    current,
    policy,
    bundle,
    get,
    personId: actor.personId,
    now: new Date(store.clock()).toISOString(),
    verify: (ref) => store.blobs.content(w, actor.principalId, ref.digest, current.scope),
    hasOpenAppeal: (rid) => hasOpenAppeal(store, w, actor.meetId, rid),
  });
  changeCase(store, w, current, patch, { commandId, ...patch });
  return resourceRef('cases', id);
}

/**
 * RouteCase.
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'RouteCase'>} c
 */
export function routeCase(store, c) {
  const { w, actor, x, id, ctx, handoff } = c;
  const { current, policy, manifest } = ctx;
  requireValue(current.caseRevision === x.expectedCaseRevision, 'CASE_REVISION_MISMATCH');
  requireValue(!x.policyPin || isDeepStrictEqual(x.policyPin, routingPin(manifest, policy)), 'ROUTING_STALE');
  requireValue(x.routeReason.trim(), 'ROUTE_REASON_REQUIRED', 422);
  if (ctx.appeal)
    requireValue(
      (handoff ? x.admissibility === 'ADMISSIBLE' : !ctx.appealMerits && x.admissibility === 'UNDECIDED') &&
        x.bodyId === null &&
        x.routeReason.trim(),
      'APPEAL_ADMISSIBILITY_REVIEW_REQUIRED',
    );
  if (policy.method === 'EXTERNAL_RECORD_ONLY') {
    requireValue(x.admissibility === 'UNDECIDED' && x.bodyId === null, 'EXTERNAL_JURISDICTION_ONLY');
    if (current.lifecycle !== 'OPEN')
      requireValue(currentRouting(store, w, id).policyId === policy.policyId, 'JURISDICTION_REVIEW_REQUIRED');
  }
  const routing = {
    ...x,
    ...(ctx.appeal && { appealReview: ctx.appeal.review }),
    policyRevision: policy.policyRevision,
    manifestDigest: digest(manifest),
    issuedBy: actor.personId,
  };
  saveNextRecord(store, w, id, 'routing', id, routing, actor);
  changeCase(
    store,
    w,
    current,
    {
      lifecycle: 'ROUTED',
      admissibility: x.admissibility,
      ...(handoff && { decisionHeadId: null, appealAdmissionDecisionId: ctx.admissionId }),
    },
    routing,
  );
  return resourceRef('cases', id);
}

/**
 * @param {DeliberationStore} store
 * @param {string} w
 * @param {import('./procedure-operations.mjs').CommandFor<'LinkCases'>} cmd
 */
export function linkCases(store, w, actor, cmd, bytes) {
  const { caseIds, relation } = cmd.payload;
  requireValue(distinct(caseIds) && caseIds.includes(cmd.targetId), 'INVALID_CASE_LINK', 422);
  const cases = caseIds.map((id) => {
    const { current } = procedureContext(store, w, actor, id, 'LinkCases');
    requireValue(!unresolvedConflict(store, w, id, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
    return current;
  });
  if (relation === 'APPEAL_OF') {
    const appeal = cases.find((c) => c.caseId === cmd.targetId);
    const underlying = cases.find((c) => c.caseId !== cmd.targetId);
    requireValue(
      cases.length === 2 &&
        appeal.caseKind === 'APPEAL' &&
        appeal.appealedDecisionId &&
        requireRecord(store, w, 'decisions', appeal.appealedDecisionId).caseId === underlying.caseId,
      'APPEAL_LINK_MISMATCH',
    );
  }
  recordCommand(store, w, cmd.targetId, actor, cmd.commandId, bytes);
  for (const current of cases) {
    const relatedCaseIds = [...new Set([...current.relatedCaseIds, ...caseIds])]
      .filter((id) => id !== current.caseId)
      .sort();
    requireValue(relatedCaseIds.length <= 1000, 'CASE_LINK_LIMIT');
    if (sameIds(current.relatedCaseIds, relatedCaseIds)) continue;
    // A later filing may refer to a closed case. The association preserves its closure and custody record.
    if (current.decisionHeadId) {
      requireValue(
        requireRecord(store, w, 'decision-status', current.decisionHeadId).value.effectStatus === 'APPLIED',
        'APPLICATION_PENDING',
      );
    }
    changeCase(store, w, current, { relatedCaseIds }, { ...cmd.payload, commandId: cmd.commandId });
  }
  return resourceRef('cases', cmd.targetId);
}
