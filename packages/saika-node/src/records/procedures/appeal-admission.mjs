// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { ApiError } from '../../wire.mjs';

// An appointed examiner decides standing, fees and time limits after reviewing the filed exhibits.
export function checkAdmissionReview(payload, current, appeal, frozenDocument) {
  if (!appeal.sourceCurrent) throw new ApiError(409, 'APPEAL_TARGET_REVIEW_REQUIRED');
  const review = payload.admissionReview;
  function matchesPolicy(policyId, citedId, evidenceDigest) {
    return (
      policyId === citedId &&
      (policyId === null ? evidenceDigest === null : evidenceDigest && frozenDocument(evidenceDigest))
    );
  }
  const filer =
    review?.standingCategory === 'TEAM_REPRESENTATIVE'
      ? current.representation?.representativeRef
      : current.reportedByRef;
  if (
    !review ||
    !filer ||
    review.appellantRef !== filer ||
    !appeal.standing.includes(review.standingCategory) ||
    payload.caseId !== current.caseId ||
    payload.status !== 'ADMISSIBLE' ||
    payload.deadlineDispositionId !== null ||
    !frozenDocument(review.standingEvidenceDigest) ||
    !matchesPolicy(
      appeal.source.deadlinePolicy?.policyId ?? null,
      review.deadlinePolicyId,
      review.deadlineEvidenceDigest,
    ) ||
    !matchesPolicy(appeal.feePolicyRef, review.feePolicyId, review.feeEvidenceDigest)
  )
    throw new ApiError(409, 'APPEAL_ADMISSION_EVIDENCE_REQUIRED');
}
