// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { containsScope, receiptScopeKey } from '../../procedure-validation.mjs';
import { ApiError, readCommand } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';
import { elapsedAtLeast, utcClockTick } from '../cases/utc-instant.mjs';
import { wireDocumentBytes } from '../evidence/blob-store.mjs';
import { allowedTimetableEffects } from '../office/schedule-effects.mjs';

export function classifyOrdinaryOfficeFiling(filedAt, heldAt, meetingRecordedAt) {
  if (
    heldAt.basis !== 'OFFICIAL_ATTESTATION' ||
    !heldAt.occurredAt ||
    heldAt.uncertaintyMs === null ||
    !heldAt.evidenceRefs.length
  )
    return 'UNRESOLVED';
  const filed = Date.parse(filedAt),
    held = Date.parse(heldAt.occurredAt),
    uncertainty = Number(heldAt.uncertaintyMs);
  if (!Number.isSafeInteger(uncertainty) || uncertainty < 0) return 'UNRESOLVED';
  // The minutes cannot predate the earliest possible meeting, even within one clock tick.
  if (!elapsedAtLeast(heldAt.occurredAt, meetingRecordedAt, -BigInt(uncertainty))) return 'UNRESOLVED';
  // Keep filing classification conservative across the whole clock ticks at both ends.
  if (filed < held - uncertainty) return 'BEFORE';
  if (filed > utcClockTick(heldAt.occurredAt) + uncertainty) return 'AFTER';
  return 'UNRESOLVED';
}

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').DecisionProposal} DecisionProposal
 * @typedef {import('../office/schedule-effects.mjs').ManualPayload} ManualPayload
 */

/**
 * @param {DecisionProposal['effects'][number]['payload']} payload
 * @returns {Pick<ManualPayload, 'officeTimetableReview' | 'officePostponement'>}
 */
function timetableFields(payload) {
  return 'officeTimetableReview' in payload || 'officePostponement' in payload ? payload : {};
}

/**
 * A ruling can require a paper by policy even when the drafter supplied none.
 * The run change and the manual outcome may appear in either order.
 * @param {import('@sasakiuri/saika-protocol/v3').ProcedureCase} current
 * @param {DecisionProposal} proposal
 * @param {import('@sasakiuri/saika-protocol/v3').AuthorityPolicy} policy
 * @param {string[]} excluded
 * @returns {ManualPayload | null}
 */
function timetablePaper(current, proposal, policy, external, excluded) {
  const attached = proposal.effects.find(({ payload }) => {
    const fields = timetableFields(payload);
    return fields.officeTimetableReview || fields.officePostponement;
  });
  const effect = attached ?? proposal.effects[0];
  const { officeTimetableReview: ordinary, officePostponement: postponement } = timetableFields(effect.payload);
  if (!policy.officeTimetableRule && !policy.officePostponementRule && !attached) return null;
  const review = postponement ?? ordinary;
  const clause = postponement ? policy.officePostponementRule : policy.officeTimetableRule?.ruleRef;
  if (
    !review ||
    !clause ||
    (postponement && ordinary) ||
    external ||
    current.caseKind !== 'SCHEDULE_VARIATION' ||
    !allowedTimetableEffects(proposal, postponement) ||
    effect.kind !== 'MANUAL_OUTCOME_ONLY' ||
    excluded.some((key) => effect.payload[key]) ||
    effect.target.targetKind !== 'PROCEDURE' ||
    effect.target.targetId !== current.caseId ||
    !proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, clause))
  )
    throw new ApiError(
      409,
      postponement || (!ordinary && policy.officePostponementRule)
        ? 'OFFICE_POSTPONEMENT_RULE_REQUIRED'
        : 'OFFICE_TIMETABLE_RULE_REQUIRED',
    );
  return effect.payload;
}

/**
 * Checks an ordinary timetable review or a postponement, with the run change a postponement may carry as a second
 * effect. `excluded` names the papers that may not accompany either on its effect.
 */
export function checkOfficeTimetableReview(db, blobs, actor, current, proposal, policy, external, excluded) {
  const paper = timetablePaper(current, proposal, policy, external, excluded);
  if (!paper) return;
  const { officeTimetableReview: ordinary, officePostponement: postponement } = paper;
  const review = postponement ?? ordinary;
  const { workspaceId, meetId } = actor;
  const includesDocument = (digest) =>
    current.evidenceRefs.some((ref) => ['DOCUMENT', 'SIGNED_MINUTES'].includes(ref.kind) && ref.digest === digest);
  const mismatch = postponement ? 'OFFICE_POSTPONEMENT_SOURCE_MISMATCH' : 'OFFICE_TIMETABLE_SOURCE_MISMATCH';
  if (!includesDocument(review.requestDocumentDigest)) throw new ApiError(409, mismatch);
  // The exhibit is read from the case filing that cites it.
  const { owner } = filedReceipt(db, workspaceId, current.caseId);
  const exhibit = wireDocumentBytes(blobs.content(workspaceId, owner, review.requestDocumentDigest, current.scope));
  if (!exhibit) throw new ApiError(409, mismatch);
  const submitted = readCommand(exhibit);
  const original = db
    .prepare('SELECT record,source_command FROM schedule_proposal_filings WHERE workspace=? AND meet=? AND id=?')
    .get(workspaceId, meetId, review.scheduleProposalId);
  if (!original || !isDeepStrictEqual(submitted, readCommand(original.source_command)))
    throw new ApiError(409, mismatch);
  const filing = JSON.parse(original.record);
  if (
    filing.scheduleRevision !== review.expectedScheduleRevision ||
    filing.filing.filedByPersonId !== current.reportedByRef ||
    !includesDocument(filing.changeDigest) ||
    receiptScopeKey(filing.affectedScope) !== receiptScopeKey(current.scope)
  )
    throw new ApiError(409, mismatch);
  if (postponement) {
    const sources = [postponement.previousTimetableDigest, postponement.disruptionEvidenceDigest];
    const filed = filing.filing.evidenceRefs;
    if (
      BigInt(postponement.revisedScheduleRevision) <= BigInt(filing.scheduleRevision) ||
      postponement.revisedTimetableDigest !== filing.changeDigest ||
      !sources.every((d) => includesDocument(d) && filed.some((r) => r.digest === d))
    )
      throw new ApiError(409, mismatch);
  } else {
    const minute = db
      .prepare('SELECT record FROM technical_meetings WHERE workspace=? AND meet=? AND id=?')
      .get(workspaceId, meetId, policy.officeTimetableRule.meetingId);
    const meeting = minute && JSON.parse(minute.record);
    if (
      !meeting ||
      !includesDocument(ordinary.minutesDigest) ||
      meeting.minutesDigest !== ordinary.minutesDigest ||
      !containsScope(meeting.scope, current.scope)
    )
      throw new ApiError(409, mismatch);
    const timing = classifyOrdinaryOfficeFiling(filing.filing.filedAt, meeting.heldAt, meeting.recordedAt);
    if (timing === 'UNRESOLVED') throw new ApiError(409, 'OFFICE_TIMETABLE_TIMING_UNRESOLVED');
    if (ordinary.disposition === 'APPROVE_PAPER_REVISION' && timing === 'AFTER')
      throw new ApiError(409, 'ORDINARY_TIMETABLE_CHANGE_AFTER_MEETING');
  }
  if (
    ![current.reportedByRef, ...(filing.filing.affectedRecipientRefs ?? [])].every((id) =>
      review.affectedRecipientRefs.includes(id),
    )
  )
    throw new ApiError(409, 'OFFICE_TIMETABLE_RECIPIENTS_REQUIRED');
}
