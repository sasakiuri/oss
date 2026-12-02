// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { containsScope, receiptScopeKey } from './procedure-validation.mjs';
import { ApiError, readCommand } from './wire.mjs';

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
  // Date.parse truncates fractions below milliseconds. Include that fraction in the upper bound.
  const submillisecond = /\.\d{3}\d*[1-9]\d*Z$/i.test(heldAt.occurredAt) ? 1 : 0;
  if (!Number.isSafeInteger(uncertainty) || Date.parse(meetingRecordedAt) < held - uncertainty) return 'UNRESOLVED';
  if (filed < held - uncertainty) return 'BEFORE';
  if (filed > held + submillisecond + uncertainty) return 'AFTER';
  return 'UNRESOLVED';
}

export function checkOfficeTimetableReview(db, blobs, actor, current, proposal, policy, external) {
  const rule = policy.officeTimetableRule,
    effects = proposal.effects;
  if (!rule && !effects.some((e) => e.payload.officeTimetableReview)) return;
  const effect = effects[0],
    review = effect.payload.officeTimetableReview;
  if (
    !rule ||
    !review ||
    external ||
    current.caseKind !== 'SCHEDULE_VARIATION' ||
    effects.length !== 1 ||
    effect.kind !== 'MANUAL_OUTCOME_ONLY' ||
    effect.payload.officeCopyDelivery ||
    effect.target.targetKind !== 'PROCEDURE' ||
    effect.target.targetId !== current.caseId ||
    !proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, rule.ruleRef))
  )
    throw new ApiError(409, 'OFFICE_TIMETABLE_RULE_REQUIRED');

  const { workspaceId, meetId, principalId } = actor;
  const includesDocument = (digest) =>
    current.evidenceRefs.some((ref) => ['DOCUMENT', 'SIGNED_MINUTES'].includes(ref.kind) && ref.digest === digest);
  if (!includesDocument(review.requestDocumentDigest) || !includesDocument(review.minutesDigest))
    throw new ApiError(409, 'OFFICE_TIMETABLE_SOURCE_MISMATCH');
  const exhibit = blobs.content(workspaceId, principalId, review.requestDocumentDigest, current.scope);
  if (exhibit.size > 256 * 1024) throw new ApiError(409, 'OFFICE_TIMETABLE_SOURCE_MISMATCH');
  const submitted = readCommand(Buffer.concat([...exhibit.chunks]));
  const original = db
    .prepare('SELECT record,source_command FROM schedule_proposal_filings WHERE workspace=? AND meet=? AND id=?')
    .get(workspaceId, meetId, review.scheduleProposalId);
  const minute = db
    .prepare('SELECT record FROM technical_meetings WHERE workspace=? AND meet=? AND id=?')
    .get(workspaceId, meetId, rule.meetingId);
  if (!original || !minute || !isDeepStrictEqual(submitted, readCommand(original.source_command)))
    throw new ApiError(409, 'OFFICE_TIMETABLE_SOURCE_MISMATCH');
  const filing = JSON.parse(original.record),
    meeting = JSON.parse(minute.record);
  if (
    filing.scheduleRevision !== review.expectedScheduleRevision ||
    filing.filing.filedByPersonId !== current.reportedByRef ||
    !includesDocument(filing.changeDigest) ||
    meeting.minutesDigest !== review.minutesDigest ||
    !containsScope(meeting.scope, current.scope) ||
    receiptScopeKey(filing.affectedScope) !== receiptScopeKey(current.scope)
  )
    throw new ApiError(409, 'OFFICE_TIMETABLE_SOURCE_MISMATCH');
  const beforeOrAfter = classifyOrdinaryOfficeFiling(filing.filing.filedAt, meeting.heldAt, meeting.recordedAt);
  if (beforeOrAfter === 'UNRESOLVED') throw new ApiError(409, 'OFFICE_TIMETABLE_TIMING_UNRESOLVED');
  if (review.disposition === 'APPROVE_PAPER_REVISION' && beforeOrAfter === 'AFTER')
    throw new ApiError(409, 'ORDINARY_TIMETABLE_CHANGE_AFTER_MEETING');
  if (
    ![current.reportedByRef, ...(filing.filing.affectedRecipientRefs ?? [])].every((id) =>
      review.affectedRecipientRefs.includes(id),
    )
  )
    throw new ApiError(409, 'OFFICE_TIMETABLE_RECIPIENTS_REQUIRED');
}
