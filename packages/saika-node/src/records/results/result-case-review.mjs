// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';

import { authorityPayloadDigest as digest, scopesOverlap } from '../../procedure-validation.mjs';
import { ApiError } from '../../wire.mjs';
import { meetReceipts } from '../cases/case-receipts.mjs';
import { hasDecisionClosure } from '../cases/procedure-records.mjs';
import { applicationConfirmed } from '../procedures/case-disposition.mjs';

export function reviewCases({ db, entries, venueResults }, workspace, scope, pendingProtests) {
  const hash = createHash('sha256');
  let count = 0,
    unresolved = 0,
    blockingCases = 0,
    applicationPending = 0;
  const status = db.prepare(`SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind=? AND id=?
    ORDER BY version DESC LIMIT 1`);
  for (const { record } of meetReceipts(db, workspace, scope.meetId)) {
    const receipt = JSON.parse(record);
    if (!scopesOverlap(scope, receipt.scope)) continue;
    const filing = entries.project(workspace, receipt);
    const decision = filing.decisionHeadId;
    const read = (kind) => JSON.parse(status.get(workspace, filing.caseId, kind, decision)?.record ?? 'null');
    const current = decision ? read('decision-status') : null,
      outbox = decision ? read('decision-outbox') : null;
    const closed = hasDecisionClosure(filing);
    const staleEntryResults =
      outbox?.entryInputs && outbox.applicationState === 'APPLIED' && !venueResults.applicationsCurrent(outbox);
    const open = !closed || ['UNDER_APPEAL', 'REVIEW_REQUIRED'].includes(current?.reviewStatus);
    if (open) unresolved++;
    if (decision && (!current || !outbox || staleEntryResults || !applicationConfirmed(decision, current, outbox)))
      applicationPending++;
    if (pendingProtests) {
      if (!decision && filing.lifecycle !== 'CLOSED' && ['GENERAL_PROTEST', 'SCORE_PROTEST'].includes(filing.caseKind))
        pendingProtests.add(filing.caseId);
      else if (decision) {
        // A policy can tolerate outstanding applications only for a known, current decision.
        const states = ['PENDING', 'PARTIALLY_APPLIED', 'APPLIED'];
        if (
          staleEntryResults ||
          (!closed && filing.lifecycle !== 'DECIDED') ||
          current?.currentHeadId !== decision ||
          current.reviewStatus !== 'CURRENT' ||
          current.stayedEffectIds.length ||
          !states.includes(current.effectStatus) ||
          !states.includes(outbox?.applicationState)
        )
          blockingCases++;
      } else if (open) blockingCases++;
    }
    hash.update(
      digest({
        caseId: filing.caseId,
        revision: filing.caseRevision,
        caseDigest: filing.caseDigest,
        decision,
        ...(outbox?.entryInputs && { staleEntryResults: Boolean(staleEntryResults) }),
        currentStatus: current ? digest(current) : null,
        application: outbox ? digest(outbox) : null,
      }),
    );
    count++;
  }
  return {
    count: String(count),
    unresolved: String(unresolved),
    applicationPending: String(applicationPending),
    ...(pendingProtests && { unresolvedProtests: String(pendingProtests.size), blockingCases: String(blockingCases) }),
    digest: 'sha256:' + hash.digest('hex'),
  };
}

/**
 * @typedef {import('./candidate-input.mjs').ReservedCut} ReservedCut
 * @param {Pick<ReservedCut, 'purpose' | 'caseReview'> & { procedure?: Pick<NonNullable<ReservedCut['procedure']>, 'allowAnnotatedUnresolvedProtests' | 'requireAllRelatedDecisionEffectsApplied'> }} cut
 */
export function checkResultCases(cut) {
  const review = cut.caseReview;
  if (cut.purpose === 'PRELIMINARY_RESULTS') {
    if (
      review.blockingCases !== '0' ||
      (review.unresolvedProtests !== '0' && !cut.procedure.allowAnnotatedUnresolvedProtests)
    )
      throw new ApiError(409, 'RESULT_CASE_REVIEW_PENDING');
    if (cut.procedure.requireAllRelatedDecisionEffectsApplied && review.applicationPending !== '0')
      throw new ApiError(409, 'RESULT_APPLICATION_PENDING');
  } else if (cut.purpose === 'FINAL_RESULTS' && (review.unresolved !== '0' || review.applicationPending !== '0'))
    throw new ApiError(409, 'RESULT_CASE_REVIEW_PENDING');
}
