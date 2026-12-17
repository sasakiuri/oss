// SPDX-License-Identifier: MIT
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { requireValue, validateRecord } from '../../wire.mjs';
import { isApplied, isCurrentDecision, isServed, isUnstayed } from '../cases/procedure-records.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';

import { decisionEffect } from './decision-effects.mjs';
import { decisionClosures } from './procedure-case.mjs';

export function checkCaseWithdrawal(db, workspace, current, proposal, policy, cut, decisionFrom) {
  const effects = proposal.effects.filter((effect) => effect.payload.acceptedWithdrawal);
  if (!effects.length) return;
  const [effect] = effects;
  const withdrawal = effect.payload.acceptedWithdrawal;
  const rule = policy.caseWithdrawalRule;
  requireValue(
    proposal.effects.length === 1 &&
      effect.kind === 'MANUAL_OUTCOME_ONLY' &&
      effect.target.targetKind === 'PROCEDURE' &&
      Object.keys(effect.payload).every((key) =>
        ['description', 'evidenceRefs', 'automaticApplication', 'acceptedWithdrawal'].includes(key),
      ) &&
      effect.target.targetId === current.caseId &&
      rule?.ruleRef.verification === 'EVENT_ADOPTED' &&
      isDeepStrictEqual(withdrawal.ruleRef, rule.ruleRef) &&
      proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, rule.ruleRef)),
    'WITHDRAWAL_RULE_REQUIRED',
  );
  const parties = { REPORTER: current.reportedByRef, REPRESENTATIVE: current.representation?.representativeRef };
  requireValue(
    rule.parties.some((role) => parties[role] === withdrawal.partyId),
    'WITHDRAWAL_PARTY_NOT_AUTHORIZED',
  );
  requireValue(cut.partySubmissionIds.includes(withdrawal.requestId), 'WITHDRAWAL_REQUEST_REQUIRED');
  const entry = db
    .prepare(
      "SELECT record_bytes FROM case_entries WHERE workspace=? AND case_id=? AND entry_id=? AND operation='RecordPartySubmission'",
    )
    .get(workspace, current.caseId, withdrawal.requestId);
  const request =
    entry && JSON.parse(/** @type {any} JSON.parse reads the buffer as text. */ (Buffer.from(entry.record_bytes)));
  requireValue(
    request?.submissionKind === 'WITHDRAWAL_REQUEST' && request.partyId === withdrawal.partyId,
    'WITHDRAWAL_REQUEST_REQUIRED',
  );
  if (decisionFrom) {
    const { occurredAt, uncertaintyMs, evidenceRefs } = request.received;
    requireValue(
      occurredAt && uncertaintyMs != null && (request.evidenceRefs.length || evidenceRefs.length),
      'WITHDRAWAL_REQUEST_TIME_UNCONFIRMED',
    );
    const elapsedMs = Date.parse(decisionFrom) - Date.parse(occurredAt);
    requireValue(Number.isSafeInteger(elapsedMs), 'WITHDRAWAL_REQUEST_TIME_UNCONFIRMED');
    const margin = BigInt(elapsedMs) - BigInt(uncertaintyMs);
    // Date.parse truncates subseconds after milliseconds. The remainder decides equality at the boundary.
    const fraction = (instant) => (utcInstantKey(instant).split('.')[1] ?? '').slice(3);
    requireValue(
      margin > 0n || (margin === 0n && fraction(occurredAt) <= fraction(decisionFrom)),
      'WITHDRAWAL_REQUEST_TIME_UNCONFIRMED',
    );
  }
}

export function decisionClosure(decision) {
  const effect = decision.proposal.effects[0];
  if (effect.payload.acceptedWithdrawal) return 'WITHDRAWAL_ACCEPTED';
  if (effect.kind === 'SET_ADMISSIBILITY' && effect.payload.status === 'INADMISSIBLE') return 'INADMISSIBLE';
  return 'RESOLVED';
}

export function applicationConfirmed(decisionId, status, outbox) {
  return (
    isCurrentDecision(status, decisionId) &&
    isApplied(status) &&
    status.pendingTargetIds.length === 0 &&
    isUnstayed(status) &&
    outbox.applicationState === 'APPLIED'
  );
}

export function hasPendingReview(decision, status, bundle, hasOpenAppeal) {
  const appeal = bundle.appealPolicies.find((p) => p.policyId === decision.proposal.appealPolicyId);
  const notice = bundle.noticePolicies.find((p) => p.policyId === decision.proposal.noticePolicyId);
  const needsDeadlineReview = (id) =>
    id && bundle.deadlinePolicies.find((p) => p.policyId === id)?.trigger !== 'NOT_APPLICABLE';
  return (
    !appeal ||
    notice?.purpose !== 'DECISION_SERVICE' ||
    appeal.ordinaryAppealAllowed !== false ||
    needsDeadlineReview(appeal.deadlinePolicyId) ||
    needsDeadlineReview(notice.deadlinePolicyId) ||
    !isServed(status) ||
    hasOpenAppeal(decision.decisionId)
  );
}

// Closure uses the reviewed case revision and, for venue corrections, the current archived entries.
export function canCloseDecidedCase({ current, decision, status, outbox, bundle, hasOpenAppeal, venueResults }) {
  if (
    !decision ||
    current.lifecycle !== 'DECIDED' ||
    decision.decisionId !== current.decisionHeadId ||
    !applicationConfirmed(decision.decisionId, status, outbox) ||
    !status.noticeIds.length ||
    status.pendingNoticeRecipientRefs?.length ||
    outbox.applicationReceiptIds?.length !== decision.proposal.effects.length ||
    hasPendingReview(decision, status, bundle, hasOpenAppeal)
  )
    return false;
  const { proposal } = decision;
  const issuedRevision = BigInt(proposal.expectedCaseRevision) + 1n;
  const entry = decisionEffect(proposal);
  if (decisionClosure(decision) === 'INADMISSIBLE') {
    const [effect] = proposal.effects;
    return (
      current.caseKind === 'APPEAL' &&
      current.admissibility === 'INADMISSIBLE' &&
      !!current.appealedDecisionId &&
      decision.appealReview?.decisionId === current.appealedDecisionId &&
      decision.appealReview.ordinaryAppealAllowed === false &&
      proposal.effects.length === 1 &&
      effect.payload.caseId === current.caseId &&
      proposal.affectedTargets.length === 1 &&
      effect.target.targetKind === 'PROCEDURE' &&
      effect.target.targetId === current.caseId &&
      current.caseRevision === String(issuedRevision + 1n)
    );
  }
  return (
    current.admissibility === 'ADMISSIBLE' &&
    current.caseRevision === String(issuedRevision + (entry.appliedRevisions ?? 0n)) &&
    !!entry.closable({ current, decision, outbox, venueResults })
  );
}

/** These are local custody records. External transmission and receipt need their own evidence. */
export function recordCaseDisposition({
  cmd,
  current,
  policy,
  bundle,
  get,
  verify,
  personId,
  now,
  hasOpenAppeal,
  venueResults,
}) {
  const { operation, payload } = cmd;
  requireValue(payload.expectedCaseRevision === current.caseRevision, 'CASE_REVISION_MISMATCH');
  const decisionId = current.decisionHeadId;
  const decision = decisionId && get('decisions', decisionId);
  const status = decisionId && get('decision-status', decisionId);
  const outbox = decisionId && get('decision-outbox', decisionId);
  if (operation === 'CloseProcedureCase' && decisionClosures.includes(payload.closure)) {
    const withdrawal = decision?.proposal.effects[0].payload.acceptedWithdrawal;
    requireValue(
      !payload.handover &&
        decision &&
        payload.decisionId === decisionId &&
        payload.reason.trim() &&
        payload.closure === decisionClosure(decision),
      'CLOSURE_BASIS_MISMATCH',
    );
    requireValue(
      canCloseDecidedCase({ current, decision, status, outbox, bundle, hasOpenAppeal, venueResults }),
      'CLOSURE_OBLIGATIONS_PENDING',
    );
    requireValue(payload.applicationBarrierId === decisionId, 'CLOSURE_BARRIER_MISMATCH');
    requireValue(
      isDeepStrictEqual([...payload.noticeIds].sort(), [...status.noticeIds].sort()),
      'CLOSURE_NOTICE_MISMATCH',
    );
    const closureRecord = validateRecord('CaseClosure', {
      closure: payload.closure,
      ...(withdrawal && { acceptedWithdrawal: withdrawal }),
      decisionId,
      decisionRevision: decision.decisionRevision,
      statusRevision: status.statusRevision,
      applicationBarrierId: decisionId,
      applicationReceiptIds: outbox.applicationReceiptIds,
      noticeIds: status.noticeIds,
      reason: payload.reason,
      closedByPersonId: personId,
      closedAt: now,
    });
    return { lifecycle: 'CLOSED', closureRecord };
  }
  if (decision) {
    requireValue(applicationConfirmed(decisionId, status, outbox), 'REFERRAL_APPLICATION_PENDING');
  } else {
    requireValue(
      policy.method === 'EXTERNAL_RECORD_ONLY' && current.admissibility === 'UNDECIDED',
      'REFERRAL_DECISION_REQUIRED',
    );
  }
  if (operation === 'ReferToExternalAuthority') {
    requireValue(isDeepStrictEqual(current.scope, payload.affectedScope), 'REFERRAL_SCOPE_MISMATCH');
    if (decision) {
      const [effect] = decision.proposal.effects;
      requireValue(
        decision.proposal.effects.length === 1 &&
          effect.kind === 'REFERRAL_ONLY' &&
          effect.target.targetId === current.caseId &&
          effect.payload.externalAuthorityName === payload.authorityName &&
          get('referral-register', effect.payload.referralId).event.decisionId === decisionId,
        'REFERRAL_DESTINATION_MISMATCH',
      );
    } else {
      requireValue(policy.referralAuthorities?.includes(payload.authorityName), 'REFERRAL_DESTINATION_MISMATCH');
      requireValue(policy.requiredConsultationRoles.length === 0, 'CONSULTATION_MISSING');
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
  requireValue(
    current.lifecycle === 'REFERRED' &&
      handover &&
      current.referral?.referralId === handover.referralId &&
      current.referral.caseRevision === current.caseRevision,
    'CURRENT_REFERRAL_REQUIRED',
  );
  requireValue(
    ['REFERRED', 'CLOSED_UNRESOLVED'].includes(closure) && payload.decisionId === decisionId,
    'CLOSURE_BASIS_MISMATCH',
  );
  const pending = handover.outstandingObligations;
  const hasOutstandingWork = pending.length > 0;
  requireValue(
    (closure === 'CLOSED_UNRESOLVED') === hasOutstandingWork &&
      pending.every((item) => item.trim()) &&
      handover.nextAction.trim() &&
      payload.reason.trim(),
    'HANDOVER_OBLIGATIONS_REQUIRED',
  );
  const notices = status?.noticeIds ?? [];
  requireValue(isDeepStrictEqual([...payload.noticeIds].sort(), [...notices].sort()), 'CLOSURE_NOTICE_MISMATCH');
  // This implementation has a single local application barrier with a single confirmed receipt.
  const receiptIds = outbox?.applicationReceiptIds ?? [];
  requireValue(
    decision
      ? receiptIds.length === 1 && payload.applicationBarrierId === receiptIds[0]
      : payload.applicationBarrierId === null,
    'CLOSURE_BARRIER_MISMATCH',
  );
  if (decision && closure !== 'CLOSED_UNRESOLVED')
    requireValue(!hasPendingReview(decision, status, bundle, hasOpenAppeal), 'CLOSURE_OBLIGATIONS_PENDING');
  requireValue(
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
