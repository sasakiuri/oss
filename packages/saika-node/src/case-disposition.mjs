// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { ApiError, validateRecord } from './wire.mjs';

function check(value, code) {
  if (!value) throw new ApiError(409, code);
}

/** These are local custody records. External transmission and receipt need their own evidence. */
export function recordCaseDisposition({ cmd, current, policy, bundle, get, verify, personId, now, hasOpenAppeal }) {
  const { operation, payload } = cmd;
  check(payload.expectedCaseRevision === current.caseRevision, 'CASE_REVISION_MISMATCH');
  const decisionId = current.decisionHeadId;
  const decision = decisionId && get('decisions', decisionId);
  const status = decisionId && get('decision-status', decisionId);
  const outbox = decisionId && get('decision-outbox', decisionId);
  if (decision) {
    check(
      status.currentHeadId === decisionId &&
        status.reviewStatus === 'CURRENT' &&
        status.effectStatus === 'APPLIED' &&
        status.pendingTargetIds.length === 0 &&
        status.stayedEffectIds.length === 0 &&
        outbox.applicationState === 'APPLIED',
      'REFERRAL_APPLICATION_PENDING',
    );
  } else {
    check(
      policy.method === 'EXTERNAL_RECORD_ONLY' && current.admissibility === 'UNDECIDED',
      'REFERRAL_DECISION_REQUIRED',
    );
  }
  if (operation === 'ReferToExternalAuthority') {
    check(isDeepStrictEqual(current.scope, payload.affectedScope), 'REFERRAL_SCOPE_MISMATCH');
    if (decision) {
      const [effect] = decision.proposal.effects;
      check(
        decision.proposal.effects.length === 1 &&
          effect.kind === 'REFERRAL_ONLY' &&
          effect.target.targetId === current.caseId &&
          effect.payload.externalAuthorityName === payload.authorityName &&
          get('referral-register', effect.payload.referralId).event.decisionId === decisionId,
        'REFERRAL_DESTINATION_MISMATCH',
      );
    } else {
      check(policy.referralAuthorities?.includes(payload.authorityName), 'REFERRAL_DESTINATION_MISMATCH');
      check(policy.requiredConsultationRoles.length === 0, 'CONSULTATION_MISSING');
    }
    for (const ref of payload.evidenceRefs) verify(ref);
    const referral = validateRecord('CaseReferral', {
      referralId: cmd.commandId,
      authorityName: payload.authorityName,
      reason: payload.reason,
      affectedScope: payload.affectedScope,
      evidenceRefs: payload.evidenceRefs,
      referredByPersonId: personId,
      referredAt: now,
      caseRevision: String(BigInt(current.caseRevision) + 1n),
    });
    return { lifecycle: 'REFERRED', referral };
  }
  const { handover, closure } = payload;
  check(
    current.lifecycle === 'REFERRED' &&
      handover &&
      current.referral?.referralId === handover.referralId &&
      current.referral.caseRevision === current.caseRevision,
    'CURRENT_REFERRAL_REQUIRED',
  );
  check(
    ['REFERRED', 'CLOSED_UNRESOLVED'].includes(closure) && payload.decisionId === decisionId,
    'CLOSURE_BASIS_MISMATCH',
  );
  const pending = handover.outstandingObligations;
  const hasOutstandingWork = pending.length > 0;
  check(
    (closure === 'CLOSED_UNRESOLVED') === hasOutstandingWork &&
      pending.every((item) => item.trim()) &&
      handover.nextAction.trim() &&
      payload.reason.trim(),
    'HANDOVER_OBLIGATIONS_REQUIRED',
  );
  const notices = status?.noticeIds ?? [];
  check(isDeepStrictEqual([...payload.noticeIds].sort(), [...notices].sort()), 'CLOSURE_NOTICE_MISMATCH');
  // This implementation has a single local application barrier with a single confirmed receipt.
  const receiptIds = outbox?.applicationReceiptIds ?? [];
  check(
    decision
      ? receiptIds.length === 1 && payload.applicationBarrierId === receiptIds[0]
      : payload.applicationBarrierId === null,
    'CLOSURE_BARRIER_MISMATCH',
  );
  if (decision) {
    const appeal = bundle.appealPolicies.find((p) => p.policyId === decision.proposal.appealPolicyId);
    const notice = bundle.noticePolicies.find((p) => p.policyId === decision.proposal.noticePolicyId);
    const underReview =
      !appeal ||
      !notice ||
      appeal.ordinaryAppealAllowed ||
      appeal.deadlinePolicyId ||
      notice.deadlinePolicyId ||
      status.noticeState !== 'RECIPIENTS_CONFIRMED' ||
      hasOpenAppeal(decisionId);
    check(!underReview || closure === 'CLOSED_UNRESOLVED', 'CLOSURE_OBLIGATIONS_PENDING');
  }
  check(
    handover.acceptanceEvidence.some((e) => ['SIGNED_MINUTES', 'NOTICE_PROOF'].includes(e.kind)) &&
      handover.notificationEvidence.some((e) => ['SIGNED_MINUTES', 'NOTICE_PROOF'].includes(e.kind)),
    'HANDOVER_PROOF_REQUIRED',
  );
  for (const ref of [...handover.acceptanceEvidence, ...handover.notificationEvidence]) verify(ref);
  const closureRecord = validateRecord('CaseClosure', {
    closure,
    reason: payload.reason,
    closedByPersonId: personId,
    closedAt: now,
    handover,
  });
  return { lifecycle: 'CLOSED', closureRecord };
}
