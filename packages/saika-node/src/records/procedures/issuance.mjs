// SPDX-License-Identifier: MIT
// @ts-check
// Issuing a decision: the current targets of its effects, the decision record, its status, outbox and notice pin.
import { isDeepStrictEqual } from 'node:util';

import { requireValue, validateRecord } from '../../wire.mjs';
import { checkSelectionWithdrawal } from '../archive/archive-selection-withdrawal.mjs';

import { appealInformation, checkCaseEffect } from './appeal-jurisdiction.mjs';
import { reserveRehearing } from './appeal-remand.mjs';
import { checkCaseWithdrawal } from './case-disposition.mjs';
import { decisionEffect } from './decision-effects.mjs';
import { pinNoticePolicy } from './decision-notices.mjs';
import { checkRosterIssue } from './office-roster-ruling.mjs';
import { checkPartyHearing } from './party-hearing.mjs';
import { changeCase, meritsReady, requireRecord } from './procedure-case.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/** A public extract is issued natively under the policy's disclosure clause. */
export function checkPublicExtract(proposal, policy, native) {
  if (proposal.publicExtract)
    requireValue(
      native &&
        policy.publicExtractRule &&
        proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, policy.publicExtractRule)),
      'PUBLIC_EXTRACT_NOT_AUTHORIZED',
    );
}

/** @param {DeliberationStore} store */
export function issueDecision(store, w, actor, cmd, ctx, proposal, decidedByPersonIds, save, saveStatus) {
  checkRosterIssue(store.db, w, proposal);
  const { commandId, payload: x } = cmd;
  const { current, policy, bundle } = ctx;
  checkCaseEffect(store, w, ctx, proposal);
  requireValue(
    x.proposalDigest === proposal.proposalDigest &&
      x.expectedCaseRevision === current.caseRevision &&
      x.expectedDecisionHeadId === current.decisionHeadId &&
      decisionEffect(proposal).targetsCurrent(store, w, proposal, current, actor, ctx.manifest),
    'CASE_REVISION_MISMATCH',
  );
  const when = new Date(store.clock()).toISOString();
  if (proposal.effects.some((effect) => effect.payload.acceptedWithdrawal))
    checkCaseWithdrawal(
      store.db,
      w,
      current,
      proposal,
      policy,
      requireRecord(store, w, 'evidence-cuts', proposal.evidenceCutId).value,
    );
  if (policy.partyHearingRule)
    checkPartyHearing(
      store.db,
      w,
      current,
      proposal,
      policy,
      requireRecord(store, w, 'evidence-cuts', proposal.evidenceCutId).value,
      when,
    );
  const decision = {
    decisionId: commandId,
    decisionRevision: current.reconsideration
      ? String(BigInt(current.reconsideration.previousDecisionRevision) + 1n)
      : '1',
    proposal,
    authority: x.authority,
    issuedAt: { occurredAt: when, recordedAt: when, uncertaintyMs: null, basis: 'RECEIPT', evidenceRefs: [] },
    recordedByPersonId: actor.personId,
    decidedByPersonIds,
    supersedesDecisionId: current.reconsideration?.previousDecisionId ?? null,
    ...(current.reconsideration && { reconsideration: current.reconsideration }),
    statusAtRecord: 'ISSUED',
    ...(ctx.appeal && { appealReview: appealInformation(ctx.appeal) }),
    recordOrigin: 'NATIVE_ISSUANCE',
  };
  if (ctx.appealMerits) reserveRehearing(store.db, w, ctx, decision, save);
  return publishDecision(store, w, current, policy, bundle, decision, save, saveStatus);
}

/** @param {DeliberationStore} store */
export function publishDecision(store, w, current, policy, bundle, decision, save, saveStatus) {
  const { decisionId, proposal } = decision;
  if (proposal.effects[0].payload.selectionWithdrawal) {
    const checked = checkSelectionWithdrawal(
      store.db,
      store.blobs,
      w,
      proposal,
      policy,
      bundle,
      new Date(store.clock()).toISOString(),
    );
    save('selection-withdrawals', decisionId, 1, { ...checked.record, decisionId, caseId: current.caseId });
  }
  checkPublicExtract(proposal, policy, decision.recordOrigin === 'NATIVE_ISSUANCE');
  if (current.reconsideration) {
    const predecessor = decision.supersedesDecisionId;
    requireValue(
      predecessor && predecessor === current.decisionHeadId && meritsReady(store, w, current),
      'RECONSIDERATION_SOURCE_MISMATCH',
    );
    const old = requireRecord(store, w, 'decision-status', predecessor).value;
    requireValue(
      old.reviewStatus === 'REVIEW_REQUIRED' && old.currentHeadId === predecessor,
      'RECONSIDERATION_SOURCE_MISMATCH',
    );
    saveStatus(old, { currentHeadId: decisionId, reviewStatus: 'SUPERSEDED' });
  }
  const ref = save('decisions', decisionId, 1, validateRecord('DecisionRecord', decision));
  const effectStatus = proposal.effects.some((e) => e.kind === 'MANUAL_OUTCOME_ONLY')
    ? 'MANUAL_RECONCILIATION_REQUIRED'
    : 'PENDING';
  const noticePin = pinNoticePolicy(store.db, w, decision, current, policy, bundle);
  const reviewedTimetable = proposal.effects
    .map((effect) => effect.payload.officeTimetableReview ?? effect.payload.officePostponement)
    .find(Boolean);
  if (reviewedTimetable)
    requireValue(
      noticePin.recipientsKnown &&
        reviewedTimetable.affectedRecipientRefs.every((id) => noticePin.requiredRecipients.includes(id)),
      'OFFICE_TIMETABLE_RECIPIENTS_REQUIRED',
    );
  const variation = proposal.effects[0].payload.officeCopyDelivery;
  if (variation) {
    requireValue(store.clock() < Date.parse(variation.validUntil), 'OFFICE_COPY_DELIVERY_CHANGE_INVALID');
    if (variation.correction)
      requireValue(store.clock() <= Date.parse(variation.correction.dueAt), 'OFFICE_COPY_CORRECTION_OVERDUE');
    requireValue(
      noticePin.recipientsKnown && noticePin.policy.purpose === 'DECISION_SERVICE',
      'OFFICE_COPY_DELIVERY_NOTICE_REQUIRED',
    );
  }
  save('decision-notice-policy', decisionId, 1, noticePin);
  save(
    'decision-status',
    decisionId,
    1,
    validateRecord('DecisionStatus', {
      decisionId,
      statusRevision: '1',
      currentHeadId: decisionId,
      effectStatus,
      reviewStatus: 'CURRENT',
      stayedEffectIds: [],
      pendingTargetIds: proposal.affectedTargets.map((t) => t.targetId),
      noticeIds: [],
      noticeState: 'PENDING',
      pendingNoticeRecipientRefs: noticePin.requiredRecipients,
    }),
  );
  save('decision-outbox', decisionId, 1, {
    decisionId,
    effects: proposal.effects.map((e) => e.effectId),
    noticePolicyId: proposal.noticePolicyId,
    reportState: 'PENDING_REVIEW',
    noticeState: 'PENDING',
    applicationState: effectStatus,
    ...decisionEffect(proposal).outbox?.(store, w, decision),
  });
  changeCase(
    store,
    w,
    current,
    { lifecycle: 'DECIDED', decisionHeadId: decisionId, reconsideration: undefined },
    {
      decisionId,
      cutDigest: decision.authority.ballotCutDigest ?? proposal.evidenceCutDigest,
      proposalDigest: proposal.proposalDigest,
    },
  );
  return ref;
}
