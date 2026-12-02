// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { applicationConfirmed } from './case-disposition.mjs';
import { authorityPayloadDigest as digest } from './procedure-validation.mjs';
import { ApiError } from './wire.mjs';

// Each dimension can rule out overlap only when both records restrict it.
function overlaps(a, b) {
  const disjoint = (left, right) => left.length && right.length && !left.some((id) => right.includes(id));
  return (
    a.meetId === b.meetId &&
    !disjoint(a.cellIds, b.cellIds) &&
    !(a.coverage !== 'MEET' && b.coverage !== 'MEET' && disjoint(a.eventIds, b.eventIds)) &&
    !(a.coverage === 'ROUNDS' && b.coverage === 'ROUNDS' && disjoint(a.roundIds, b.roundIds)) &&
    !(a.coverage === 'TARGETS' && b.coverage === 'TARGETS' && disjoint(a.attemptIds, b.attemptIds))
  );
}

export function reviewCases(store, workspace, scope, pendingProtests) {
  const hash = createHash('sha256');
  let count = 0,
    unresolved = 0,
    blockingCases = 0,
    applicationPending = 0;
  const status = store.db
    .prepare(`SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind=? AND id=?
    ORDER BY version DESC LIMIT 1`);
  const receipts = store.db.prepare(
    'SELECT record FROM case_receipts WHERE workspace=? AND meet_id=? ORDER BY case_id',
  );
  for (const { record } of receipts.iterate(workspace, scope.meetId)) {
    const receipt = JSON.parse(record);
    if (!overlaps(scope, receipt.scope)) continue;
    const filing = store.entries.project(workspace, receipt);
    const decision = filing.decisionHeadId;
    const read = (kind) => JSON.parse(status.get(workspace, filing.caseId, kind, decision)?.record ?? 'null');
    const current = decision ? read('decision-status') : null,
      outbox = decision ? read('decision-outbox') : null;
    const closed = filing.lifecycle === 'CLOSED' && filing.closureRecord?.closure === 'RESOLVED';
    const staleEntryResults =
      outbox?.entryInputs && outbox.applicationState === 'APPLIED' && !store.venueResults.applicationsCurrent(outbox);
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
