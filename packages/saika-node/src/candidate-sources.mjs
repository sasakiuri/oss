// SPDX-License-Identifier: MIT
// @ts-check
import { authorityPayloadDigest as digest } from './procedure-validation.mjs';
import { reviewCases } from './result-case-review.mjs';
import { resolvePublicationBasis } from './rule-manifest.mjs';
import { ApiError } from './wire.mjs';

const reviewable = new Set([
  'PUBLICATION_RULE_NOT_CURRENT',
  'PUBLICATION_RULE_NOT_ADOPTED',
  'PUBLICATION_POLICY_UNRESOLVED',
  'PUBLICATION_ENGINE_NOT_ADOPTED',
]);

export function candidateSources(store, actor, scopeId, purpose, caseCoverageId, pendingProtests) {
  const { db, coverage, venueResults } = store;
  if (
    !['candidate-preparer', 'result-reviewer', 'result-publisher'].includes(actor.permission) ||
    !venueResults.assigned(actor, scopeId)
  )
    throw new ApiError(404, 'NOT_FOUND');
  if (store.config.mode !== 'ACTIVE') throw new ApiError(503, 'VENUE_RESULTS_UNAVAILABLE');
  if (!db.isTransaction) {
    db.exec('BEGIN');
    try {
      const result = candidateSources(store, actor, scopeId, purpose, caseCoverageId, pendingProtests);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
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
  const submissions = [],
    sources = [];
  const pendingVenues = store.archivedInputs.pendingVenues(actor.workspaceId, scopeId);
  for (const venueId of plan.orderedVenues) {
    const venue = plan.byVenue.get(venueId);
    const { record, current, ruleStatus } = venueResults.currentHead(actor, plan, venue);
    const reported = record && count.get(actor.workspaceId, record.submissionId).n;
    const issues = [];
    if (!record) issues.push('AWAITING_SUBMISSION');
    else if (!current) issues.push('REGISTER_CHANGED');
    else {
      if (ruleStatus !== 'MATCHED') issues.push('RULE_BASIS_DIFFERS');
      if (reported !== venue.entries.size) issues.push('MISSING_ENTRIES');
      if (record.unresolvedCaseCount !== '0') {
        if (purpose === 'PRELIMINARY_RESULTS' && procedure?.allowAnnotatedUnresolvedProtests && !pendingProtests) {
          pendingProtests = new Set();
          reviewCases(store, actor.workspaceId, plan.scope, pendingProtests);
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
