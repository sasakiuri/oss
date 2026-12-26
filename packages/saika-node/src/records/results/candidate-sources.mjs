// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { readSnapshot } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { resolvePublicationBasis } from '../../rule-manifest.mjs';
import { ApiError } from '../../wire.mjs';

import { reviewCases } from './result-case-review.mjs';

const reviewable = new Set([
  'PUBLICATION_RULE_NOT_CURRENT',
  'PUBLICATION_RULE_NOT_ADOPTED',
  'PUBLICATION_POLICY_UNRESOLVED',
  'PUBLICATION_ENGINE_NOT_ADOPTED',
]);

/**
 * @typedef {import('./candidate-input.mjs').VenueSources} VenueSources
 */

/**
 * The venue results and receipt coverage a candidate for the scope would be built from, read in one snapshot.
 * @param {{ db: any, config: any, coverage: any, venueResults: any, archivedInputs: any, entries: any }} results
 * @returns {VenueSources}
 */
export function candidateSources(results, actor, scopeId, purpose, caseCoverageId, pendingProtests) {
  const { db, config, venueResults } = results;
  if (
    !['candidate-preparer', 'result-reviewer', 'result-publisher'].includes(actor.permission) ||
    !venueResults.assigned(actor, scopeId)
  )
    throw new ApiError(404, 'NOT_FOUND');
  if (config.mode !== 'ACTIVE') throw new ApiError(503, 'VENUE_RESULTS_UNAVAILABLE');
  return readSnapshot(db, () => currentSources(results, actor, scopeId, purpose, caseCoverageId, pendingProtests));
}

/** @returns {VenueSources} */
function currentSources(results, actor, scopeId, purpose, caseCoverageId, pendingProtests) {
  const { db, coverage, venueResults, archivedInputs } = results;
  const receipt = coverage.candidateInput(actor, scopeId, caseCoverageId);
  const plan = venueResults.plans.get(scopeId);
  let procedure = null,
    procedureProblem = null;
  try {
    procedure = resolvePublicationBasis(db, actor.workspaceId, plan.scope, plan.basis, purpose);
  } catch (error) {
    if (!reviewable.has(error.code)) throw error;
    procedureProblem = error.code;
  }
  const count = db.prepare('SELECT count(*) AS n FROM venue_result_members WHERE workspace=? AND submission=?');
  /** @type {VenueSources['inputSubmissionIds']} */
  const submissions = [];
  /** @type {VenueSources['sources']} */
  const sources = [];
  const pendingVenues = archivedInputs.pendingVenues(actor.workspaceId, scopeId);
  for (const venueId of plan.orderedVenues) {
    const venue = plan.byVenue.get(venueId);
    const { record, current, ruleStatus } = venueResults.currentHead(actor, plan, venue);
    const reported = record && count.get(actor.workspaceId, record.submissionId).n;
    /** @type {VenueSources['sources'][number]['issues']} */
    const issues = [];
    if (!record) issues.push('AWAITING_SUBMISSION');
    else if (!current) issues.push('REGISTER_CHANGED');
    else {
      if (ruleStatus !== 'MATCHED') issues.push('RULE_BASIS_DIFFERS');
      if (reported !== venue.entries.size) issues.push('MISSING_ENTRIES');
      if (record.unresolvedCaseCount !== '0') {
        if (purpose === 'PRELIMINARY_RESULTS' && procedure?.allowAnnotatedUnresolvedProtests && !pendingProtests) {
          pendingProtests = new Set();
          reviewCases(results, actor.workspaceId, plan.scope, pendingProtests);
        }
        if (
          !procedure?.allowAnnotatedUnresolvedProtests ||
          !pendingProtests ||
          !venueResults.hasOnlyRegisteredProtests(actor.workspaceId, record, pendingProtests)
        )
          issues.push('VENUE_CASES_REQUIRE_REVIEW');
      }
    }
    if (pendingVenues.has(venueId)) issues.push('ARCHIVED_RESULT_INPUT_PENDING');
    if (!issues.length && procedure && receipt.dependency) submissions.push(record.submissionId);
    sources.push({
      venueId,
      submissionId: record?.submissionId ?? null,
      manifestDigest: record?.manifestDigest ?? null,
      expectedEntries: String(venue.entries.size),
      reportedEntries: record ? String(reported) : null,
      issues,
    });
  }
  const cut = {
    workspaceId: actor.workspaceId,
    scopeId,
    purpose,
    registerDigest: plan.registerDigest,
    receipt,
    procedure,
    procedureProblem,
    sources,
    inputSubmissionIds: submissions,
  };
  return { ...cut, cutDigest: digest(cut) };
}
