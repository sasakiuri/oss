// SPDX-License-Identifier: Apache-2.0
// @ts-check

import { canonicalWireValue as canonical } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { verificationKey } from '../../venue-sync/venue-authority-fence.mjs';
import { ApiError, validateRecord } from '../../wire.mjs';
import { decodeSignature, verifySignature } from '../evidence/signed-statement.mjs';

function requireCase(value) {
  if (!value) throw new ApiError(409, 'REPLAY_CASE_MISMATCH');
}

export function reviewRequirements(paper, frames) {
  const people = new Set(frames.flatMap((f) => f.participants.map((p) => p.id)));
  const required = paper.cases ?? [];
  const cases = new Set();
  for (const row of required) {
    requireCase(!cases.has(validateRecord('Id', row.caseId)) && people.has(row.participantId));
    cases.add(row.caseId);
    validateRecord('Id', row.attemptId);
  }
}
function record(db, id) {
  const saved = db.prepare('SELECT report FROM replay_case_reviews WHERE id=?').get(id);
  return saved && JSON.parse(saved.report);
}
export function waitingFor(db, paper) {
  return (paper.cases ?? []).filter((row) => {
    const filed = record(db, row.caseId);
    if (!filed && row.onReceipt === true) return false;
    const notice = filed?.notice;
    return !(
      filed?.entry.lifecycle === 'CLOSED' &&
      notice?.effectStatus === 'APPLIED' &&
      notice.reviewStatus === 'CURRENT' &&
      notice.noticeState === 'RECIPIENTS_CONFIRMED' &&
      notice.noticeIds.length &&
      !notice.pendingNoticeRecipientRefs.length &&
      !notice.stayedEffectIds.length &&
      !notice.pendingTargetIds.length
    );
  });
}
export function fileCaseReview(db, paper, key, payload) {
  const { report, signature } = payload;
  requireCase(
    typeof signature === 'string' &&
      report &&
      verifySignature(canonical(report), verificationKey(key), decodeSignature(signature, 'base64', 'lenient')),
  );
  const { entry, notice, planId } = report;
  validateRecord('ProcedureCase', entry);
  const required = paper.cases?.find((r) => r.caseId === entry.caseId);
  requireCase(
    required &&
      planId === paper.planId &&
      entry.scope.cellIds.includes(paper.cellId) &&
      entry.scope.attemptIds.length === 1 &&
      entry.scope.attemptIds[0] === required.attemptId &&
      paper.cases.every((row) => row === required || entry.relatedCaseIds.includes(row.caseId)),
  );
  if (notice) {
    validateRecord('DecisionStatus', notice);
    requireCase(entry.decisionHeadId === notice.decisionId && notice.currentHeadId === notice.decisionId);
  }
  const before = record(db, entry.caseId);
  if (before) {
    const revision = BigInt(entry.caseRevision);
    requireCase(
      revision > BigInt(before.entry.caseRevision) ||
        (digest(entry) === digest(before.entry) &&
          notice &&
          (!before.notice || BigInt(notice.statusRevision) > BigInt(before.notice.statusRevision))),
    );
  }
  db.prepare('INSERT INTO replay_case_reviews VALUES(?,?) ON CONFLICT(id) DO UPDATE SET report=excluded.report').run(
    entry.caseId,
    JSON.stringify(report),
  );
  return { caseId: entry.caseId, caseRevision: entry.caseRevision, waitingFor: waitingFor(db, paper) };
}
