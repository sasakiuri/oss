// SPDX-License-Identifier: MIT
// @ts-check
// Decision proposals: drafting a proposal or verifying an external decision, and the advice it needs.
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, requireValue, resourceRef } from '../../wire.mjs';
import { checkSelectionWithdrawal } from '../archive/archive-selection-withdrawal.mjs';
import { readEntryCategoryCorrection } from '../cases/entry-category-correction.mjs';
import { checkFiledTimeRelief } from '../cases/filed-intervals.mjs';
import { procedureRecord } from '../cases/procedure-records.mjs';
import { scheduledChanges } from '../office/scheduled-runs.mjs';

import { appealInformation, checkCaseEffect } from './appeal-jurisdiction.mjs';
import { checkCaseWithdrawal } from './case-disposition.mjs';
import { externalDecisionAuthority } from './external-decision.mjs';
import { checkPublicExtract, publishDecision } from './issuance.mjs';
import { checkOfficeCopyDelivery } from './office-copy-delivery.mjs';
import { checkOfficeHallBookings } from './office-hall-return.mjs';
import { checkOfficeRosterRuling } from './office-roster-ruling.mjs';
import { checkOfficeTimetableReview } from './office-timetable-review.mjs';
import { paperStaySource } from './paper-effect-stays.mjs';
import { checkPartyHearing } from './party-hearing.mjs';
import { changeCase, hasDecisionBasis, hashRecord, requireRecord } from './procedure-case.mjs';
import { activeAppointment, officialAppointments } from './procedure-mandates.mjs';
import { reconsiderationSource } from './reconsideration.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/**
 * DraftDecision and VerifyExternalDecision.
 * @param {DeliberationStore} store
 */
export function draftDecision(store, c) {
  const { w, actor, cmd, x, op, commandId, id, ctx, save, saveStatus, get } = c;
  const { current } = ctx;
  const p = x.proposal,
    cut = get('evidence-cuts', p.evidenceCutId);
  const external =
    op === 'VerifyExternalDecision'
      ? externalDecisionAuthority(store.db, store.blobs, w, actor, cmd, ctx, cut, store.clock())
      : null;
  const { policy, bundle, manifest } = external ?? ctx;
  checkPublicExtract(p, policy, !external);
  requireValue(
    cut.cutDigest === p.evidenceCutDigest &&
      cut.caseRevision === current.caseRevision &&
      cut.caseDigest === current.caseDigest &&
      p.factsDigest === current.caseDigest &&
      p.expectedCaseRevision === current.caseRevision &&
      isDeepStrictEqual(current.scope, p.scope) &&
      p.proposalDigest === hashRecord(p, 'proposalDigest'),
    'PROPOSAL_STALE',
  );
  requireValue(
    p.procedurePolicyId === policy.policyId &&
      p.ruleManifestDigest === digest(manifest) &&
      p.noticePolicyId === policy.noticePolicyId &&
      p.appealPolicyId === policy.appealPolicyId &&
      bundle.noticePolicies.some((n) => n.policyId === p.noticePolicyId) &&
      bundle.appealPolicies.some((n) => n.policyId === p.appealPolicyId) &&
      p.ruleRefs.every((ref) =>
        [...policy.ruleRefs, ...(ctx.appeal?.review.finalityRuleRefs ?? [])].some((r) => isDeepStrictEqual(r, ref)),
      ),
    'PROPOSAL_POLICY_MISMATCH',
  );
  const reliefIntervals = new Map();
  const clockPapers = {};
  const filedRelief = p.effects.every((effect) => {
    if (effect.kind !== 'AUTHORIZE_TIME_RELIEF') return false;
    const papers = [];
    const supported = checkFiledTimeRelief(store.db, store.blobs, w, ctx.owner, current, cut, effect, papers);
    clockPapers[effect.effectId] = papers;
    const attempt = effect.target.targetId;
    const intervals = reliefIntervals.get(attempt) ?? new Set();
    for (const interval of effect.payload.intervalRefs) {
      if (intervals.has(interval)) throw new ApiError(409, 'INTERVAL_PAPER_REVIEW_REQUIRED');
      intervals.add(interval);
    }
    reliefIntervals.set(attempt, intervals);
    return (
      supported &&
      !ctx.appeal &&
      p.scope.coverage === 'TARGETS' &&
      effect.target.targetKind === 'ATTEMPT' &&
      isDeepStrictEqual(effect.payload.attemptIds, [effect.target.targetId]) &&
      p.scope.attemptIds.includes(effect.target.targetId)
    );
  });
  checkCaseWithdrawal(store.db, w, current, p, policy, cut, external?.audit.review.decisionFrom);
  if (policy.partyHearingRule)
    checkPartyHearing(
      store.db,
      w,
      current,
      p,
      policy,
      cut,
      external?.audit.review.decisionFrom ?? new Date(store.clock()).toISOString(),
    );
  const stay = p.effects[0].kind === 'SET_STAY' && !external && paperStaySource(store, w, actor, current, p);
  const permit =
    p.effects[0].kind === 'AUTHORIZE_RECONSIDERATION' &&
    !external &&
    reconsiderationSource(store, w, actor, current, p);
  if (current.caseKind === 'RECONSIDERATION') requireValue(permit, 'RECONSIDERATION_TARGET_MISMATCH');
  if (current.reconsideration) {
    const previous = requireRecord(store, w, 'decisions', current.reconsideration.previousDecisionId).value;
    requireValue(
      p.procedurePolicyId === previous.proposal.procedurePolicyId &&
        p.ruleManifestDigest === previous.proposal.ruleManifestDigest &&
        previous.proposal.affectedTargets.every((t) =>
          p.affectedTargets.some((n) => n.targetId === t.targetId && n.targetKind === t.targetKind),
        ) &&
        p.effects.every((e) => ['MANUAL_OUTCOME_ONLY', 'SET_ENTRY_STATUS'].includes(e.kind)),
      'RECONSIDERATION_SCOPE_MISMATCH',
    );
  }
  if (ctx.remand)
    requireValue(
      !external && p.effects.every((e) => e.kind === 'MANUAL_OUTCOME_ONLY'),
      'REMAND_HEARING_AUTHORITY_REQUIRED',
    );
  const entryInputs =
    p.effects[0].kind === 'SET_ENTRY_STATUS' && !ctx.appeal && !external && store.venueResults?.decisionInputs(p);
  const runChanges = external ? null : scheduledChanges(p);
  if (runChanges?.[0].payload.action === 'POSTPONE')
    requireValue(!!ctx.policy.officePostponementRule, 'OFFICE_POSTPONEMENT_RULE_REQUIRED');
  if (runChanges) store.scheduledRuns.checkOrder(p, current, manifest, runChanges);
  const localCase =
    p.affectedTargets.length === 1 &&
    p.affectedTargets.every(
      (t) =>
        t.targetId === id &&
        t.targetKind === 'PROCEDURE' &&
        t.ownerNodeId === store.ownerNodeId &&
        t.ownerEpoch === store.ownerEpoch &&
        t.expectedRevision === current.caseRevision,
    );
  requireValue(
    store.ownerNodeId &&
      store.ownerEpoch &&
      p.effects.every(
        (e) => policy.permittedEffectKinds.includes(e.kind) && ctx.policy.permittedEffectKinds.includes(e.kind),
      ) &&
      (permit ||
        filedRelief ||
        stay ||
        entryInputs ||
        runChanges ||
        (localCase &&
          (ctx.appeal ||
            (p.effects.length === 1 && p.effects[0].kind === 'REFERRAL_ONLY') ||
            p.effects.every((e) => e.kind === 'MANUAL_OUTCOME_ONLY')))),
    'EFFECT_UNAVAILABLE',
  );
  if (filedRelief && !external && store.exhibitionClocks?.owns(p))
    save('exhibition-clock-papers', p.proposalId, 1, clockPapers);
  if (entryInputs) save('entry-decision-inputs', p.proposalId, 1, entryInputs);
  checkCaseEffect(store, w, ctx, p);
  if (ctx.policy.selectionWithdrawalRule || p.effects.some((e) => e.payload.selectionWithdrawal)) {
    requireValue(!external, 'SELECTION_WITHDRAWAL_RULE_REQUIRED');
    checkSelectionWithdrawal(store.db, store.blobs, w, p, ctx.policy, bundle, new Date(store.clock()).toISOString());
  }
  if (ctx.policy.entryCategoryRule || p.effects.some((e) => e.payload.entryCategoryCorrection)) {
    requireValue(!external, 'ENTRY_CATEGORY_AUTHORITY_REQUIRED');
    readEntryCategoryCorrection(store.db, store.blobs, w, p, ctx.policy);
  }
  if (external && ctx.policy.officePostponementRule) throw new ApiError(409, 'OFFICE_POSTPONEMENT_RULE_REQUIRED');
  if (external && ctx.policy.officeTimetableRule) throw new ApiError(409, 'OFFICE_TIMETABLE_RULE_REQUIRED');
  checkOfficeRosterRuling(store.db, store.blobs, actor, current, p, ctx.policy, bundle, external);
  checkOfficeHallBookings(store.blobs, actor, current, p, ctx.policy, external);
  checkOfficeTimetableReview(store.db, store.blobs, actor, current, p, policy, external);
  checkOfficeCopyDelivery(p, policy, manifest, store.clock(), store.db, w, current);
  requireValue(hasDecisionBasis(p), 'DECISION_BASIS_REQUIRED');
  for (const effect of p.effects) {
    if (effect.kind !== 'MANUAL_OUTCOME_ONLY') continue;
    requireValue(
      effect.payload.description.trim() && effect.payload.evidenceRefs.length,
      'MANUAL_OUTCOME_EVIDENCE_REQUIRED',
      422,
    );
    for (const ref of effect.payload.evidenceRefs) store.blobs.content(w, actor.principalId, ref.digest, current.scope);
  }
  if (external) {
    const existing = procedureRecord(store.db, w, 'decision-proposals', p.proposalId);
    if (existing) requireValue(existing.caseId === id && isDeepStrictEqual(existing.value, p), 'PROPOSAL_STALE');
    else save('decision-proposals', p.proposalId, 1, p);
    save('external-verifications', commandId, 1, external.audit);
    return publishDecision(
      store,
      w,
      current,
      policy,
      bundle,
      { ...external.decision, ...(ctx.appeal && { appealReview: appealInformation(ctx.appeal) }) },
      save,
      saveStatus,
    );
  }
  return save('decision-proposals', p.proposalId, 1, p);
}

/**
 * RecordConsultation.
 * @param {DeliberationStore} store
 */
export function recordConsultation(store, c) {
  const { w, actor, x, op, commandId, id, ctx, save, get } = c;
  const { current, policy, manifest } = ctx;
  const proposal = get('decision-proposals', x.proposalId);
  const app = officialAppointments(store, w, current.scope, x.consultedAppointmentId)[0];
  requireValue(
    proposal.expectedCaseRevision === current.caseRevision &&
      x.evidenceCutDigest === proposal.evidenceCutDigest &&
      proposal.proposalDigest === x.proposalDigest &&
      proposal.ruleManifestDigest === digest(manifest),
    'CONSULTATION_CUT_STALE',
  );
  requireValue(
    activeAppointment(store, app, current.scope) &&
      app.generation === x.appointmentGeneration &&
      app.personId === actor.personId &&
      app.eligibleFunctions.includes(op) &&
      policy.requiredConsultationRoles.includes(app.role),
    'CONSULTATION_MANDATE_REQUIRED',
    403,
  );
  for (const ref of [...x.evidenceRefs, ...x.received.evidenceRefs])
    store.blobs.content(w, actor.principalId, ref.digest, current.scope);
  const facts = { ...x, consultedPersonId: app.personId, consultedRole: app.role };
  const prior = store.db
    .prepare(
      "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='consultations' AND json_extract(record,'$.proposalId')=?",
    )
    .all(w, id, x.proposalId);
  for (const row of prior) {
    const { consultationId, ...original } = JSON.parse(/** @type {string} */ (row.record));
    if (isDeepStrictEqual(original, facts)) return resourceRef('consultations', consultationId);
  }
  const ref = save('consultations', commandId, 1, { consultationId: commandId, ...facts });
  const meeting = procedureRecord(store.db, w, 'deliberations', x.proposalId)?.value;
  if (meeting && (meeting.closedCutId || meeting.ballotRevision !== '0'))
    changeCase(store, w, current, {}, { consultationId: commandId, proposalId: x.proposalId });
  return ref;
}

/** @param {DeliberationStore} store */
export function consultations(store, w, ctx, proposal) {
  const advice = store.db
    .prepare(
      `SELECT id, record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='consultations'
    AND json_extract(record,'$.proposalDigest')=? ORDER BY id`,
    )
    .all(w, ctx.current.caseId, proposal.proposalDigest);
  const advisedRoles = new Set(advice.map((row) => JSON.parse(/** @type {string} */ (row.record)).consultedRole));
  return { advice, missing: ctx.policy.requiredConsultationRoles.filter((role) => !advisedRoles.has(role)) };
}

/** @param {DeliberationStore} store */
export function requiredAdvice(store, w, ctx, proposal) {
  const { advice, missing } = consultations(store, w, ctx, proposal);
  requireValue(!missing.length, 'CONSULTATION_MISSING');
  return advice;
}
