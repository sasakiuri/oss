// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Decision proposals: drafting a proposal or verifying an external decision, and the advice it needs.
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, requireValue, resourceRef } from '../../wire.mjs';
import { checkFiledTimeRelief } from '../cases/filed-intervals.mjs';
import { procedureRecord } from '../cases/procedure-records.mjs';
import { scheduledChanges } from '../office/schedule-effects.mjs';

import { appealInformation, checkCaseEffect } from './appeal-jurisdiction.mjs';
import { checkCaseWithdrawal } from './case-disposition.mjs';
import { externalDecisionAuthority } from './external-decision.mjs';
import { checkPublicExtract, publishDecision } from './issuance.mjs';
import { paperStaySource } from './paper-effect-stays.mjs';
import { checkDraftPapers } from './paper-extensions.mjs';
import { checkPartyHearing } from './party-hearing.mjs';
import { changeCase, hasDecisionBasis, hashRecord, requireRecord } from './procedure-case.mjs';
import { activeAppointment, officialAppointments } from './procedure-mandates.mjs';
import { reconsiderationSource } from './reconsideration.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */
/** @typedef {import('./procedure-operations.mjs').CaseCommand<'DraftDecision'|'VerifyExternalDecision'>} ProposalCommand */
/** @typedef {import('@sasakiuri/saika-protocol/v3').EvidenceCut} EvidenceCut */
/** @typedef {ReturnType<typeof externalDecisionAuthority> | null} ExternalDecision */

/**
 * DraftDecision and VerifyExternalDecision.
 * @param {DeliberationStore} store
 * @param {ProposalCommand} c
 */
export function draftDecision(store, c) {
  const { w, actor, cmd, x, op, commandId, id, ctx, save, saveStatus, get } = c;
  const { current } = ctx;
  const p = x.proposal;
  const cut = get('evidence-cuts', p.evidenceCutId);
  const external =
    op === 'VerifyExternalDecision'
      ? externalDecisionAuthority(store.db, store.blobs, w, actor, cmd, ctx, cut, store.clock())
      : null;
  const rules = external ?? ctx;
  const { policy, bundle, manifest } = rules;
  checkPublicExtract(p, policy, !external);
  checkProposalReferences(c, cut, rules);
  stageDraftEffects(store, c, cut, external);
  checkCaseEffect(store, w, ctx, p);
  checkDraftPapers({ store, w, actor, current, proposal: p, ctx, policy, bundle, manifest, external });
  checkDecisionBasis(store, c);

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
 * An outdated case or evidence cut takes precedence over a policy mismatch.
 * @param {ProposalCommand} c
 * @param {EvidenceCut} cut
 * @param {import('../../rule-manifest.mjs').ResolvedProcedure} rules
 */
function checkProposalReferences(c, cut, { policy, bundle, manifest }) {
  const { ctx } = c;
  const { current } = ctx;
  const p = c.x.proposal;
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
}

/**
 * Both policies must admit the entire proposal before any supporting papers are filed.
 * @param {DeliberationStore} store
 * @param {ProposalCommand} c
 * @param {EvidenceCut} cut
 * @param {ExternalDecision} external
 */
function stageDraftEffects(store, c, cut, external) {
  const { save } = c;
  const { proposal } = c.x;
  const { clockPapers, entryInputs } = checkDraftEffects(store, c, cut, external);
  if (clockPapers && !external && store.exhibitionClocks?.owns(proposal))
    save('exhibition-clock-papers', proposal.proposalId, 1, clockPapers);
  if (entryInputs) save('entry-decision-inputs', proposal.proposalId, 1, entryInputs);
}

/**
 * Check effects in refusal order. An appeal or external ruling cannot use a local entry decision.
 * @param {DeliberationStore} store
 * @param {ProposalCommand} c
 * @param {EvidenceCut} cut
 * @param {ExternalDecision} external
 */
function checkDraftEffects(store, c, cut, external) {
  const { w, actor, ctx, x } = c;
  const p = x.proposal;
  const { policy } = external ?? ctx;
  const clockPapers = filedReliefPapers(store, c, cut);
  checkDraftHearing(store, c, cut, external);
  const stay = p.effects[0].kind === 'SET_STAY' && !external && paperStaySource(store, w, actor, ctx.current, p);
  const permit = checkReconsideration(store, c, external);
  if (ctx.remand)
    requireValue(
      !external && p.effects.every((e) => e.kind === 'MANUAL_OUTCOME_ONLY'),
      'REMAND_HEARING_AUTHORITY_REQUIRED',
    );
  const entryInputs =
    p.effects[0].kind === 'SET_ENTRY_STATUS' && !ctx.appeal && !external && store.venueResults?.decisionInputs(p);
  const runChanges = external ? null : checkDraftSchedule(store, c);
  const localCase = allowsCaseEffects(store, c);
  requireValue(
    store.ownerNodeId &&
      store.ownerEpoch &&
      p.effects.every(
        (e) => policy.permittedEffectKinds.includes(e.kind) && ctx.policy.permittedEffectKinds.includes(e.kind),
      ) &&
      (permit || clockPapers || stay || entryInputs || runChanges || localCase),
    'EFFECT_UNAVAILABLE',
  );
  return { clockPapers, entryInputs };
}

/**
 * @param {DeliberationStore} store
 * @param {ProposalCommand} c
 * @param {EvidenceCut} cut
 * @param {ExternalDecision} external
 */
function checkDraftHearing(store, c, cut, external) {
  const { w, ctx, x } = c;
  const { policy } = external ?? ctx;
  const decisionFrom = external?.audit.review.decisionFrom;
  checkCaseWithdrawal(store.db, w, ctx.current, x.proposal, policy, cut, decisionFrom);
  if (policy.partyHearingRule)
    checkPartyHearing(
      store.db,
      w,
      ctx.current,
      x.proposal,
      policy,
      cut,
      decisionFrom ?? new Date(store.clock()).toISOString(),
    );
}

/**
 * @param {DeliberationStore} store
 * @param {ProposalCommand} c
 */
function checkDraftSchedule(store, c) {
  const { ctx, x } = c;
  const changes = scheduledChanges(x.proposal);
  if (!changes) return null;
  if (changes[0].payload.action === 'POSTPONE')
    requireValue(!!ctx.policy.officePostponementRule, 'OFFICE_POSTPONEMENT_RULE_REQUIRED');
  store.scheduledRuns.checkOrder(x.proposal, ctx.current, ctx.manifest, changes);
  return changes;
}

/**
 * Return papers only for a complete set of time relief effects. An interval may be used once per attempt.
 * @param {DeliberationStore} store
 * @param {ProposalCommand} c
 * @param {EvidenceCut} cut
 */
function filedReliefPapers(store, c, cut) {
  const { w, ctx, x } = c;
  const p = x.proposal;
  const { current } = ctx;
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
  return filedRelief ? clockPapers : null;
}

/**
 * @param {DeliberationStore} store
 * @param {ProposalCommand} c
 * @param {ExternalDecision} external
 */
function checkReconsideration(store, c, external) {
  const { w, actor, ctx, x } = c;
  const p = x.proposal;
  const { current } = ctx;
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
  return permit;
}

/**
 * @param {DeliberationStore} store
 * @param {ProposalCommand} c
 */
function allowsCaseEffects(store, c) {
  const { affectedTargets, effects } = c.x.proposal;
  if (affectedTargets.length !== 1) return false;
  const [target] = affectedTargets;
  return (
    target.targetId === c.id &&
    target.targetKind === 'PROCEDURE' &&
    target.ownerNodeId === store.ownerNodeId &&
    target.ownerEpoch === store.ownerEpoch &&
    target.expectedRevision === c.ctx.current.caseRevision &&
    (!!c.ctx.appeal ||
      (effects.length === 1 && effects[0].kind === 'REFERRAL_ONLY') ||
      effects.every((effect) => effect.kind === 'MANUAL_OUTCOME_ONLY'))
  );
}

/**
 * @param {DeliberationStore} store
 * @param {ProposalCommand} c
 */
function checkDecisionBasis(store, c) {
  const { w, actor, ctx, x } = c;
  const p = x.proposal;
  const { current } = ctx;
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
}

/**
 * RecordConsultation.
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'RecordConsultation'>} c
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
