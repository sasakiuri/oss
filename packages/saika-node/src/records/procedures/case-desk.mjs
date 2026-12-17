// SPDX-License-Identifier: MIT
// @ts-check
// Reading procedure records and the case desk: which records an official may read, and the actions the desk
// offers on a case.
import { requireAppointment } from '../../authority-registry.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, requireValue, validateRecord } from '../../wire.mjs';
import {
  isApplied,
  isUnstayed,
  procedureRecord,
  publicProcedureKinds as publicKinds,
} from '../cases/procedure-records.mjs';
import { filedRemand } from '../cases/remand-orders.mjs';

import { appealBasis, appealInformation, confirmedAdmission } from './appeal-jurisdiction.mjs';
import { applicationConfirmed, canCloseDecidedCase, decisionClosure, hasPendingReview } from './case-disposition.mjs';
import { routingPin } from './case-routing.mjs';
import { decisionEffect } from './decision-effects.mjs';
import { copyCorrectionAuthority, noticeContext } from './decision-notices.mjs';
import { advancementState } from './filed-advancement.mjs';
import { officeCopyDeliveryState, officeCopyInspectionTime } from './office-copy-delivery.mjs';
import {
  assignedCase,
  hasDecisionBasis,
  hasOpenAppeal,
  meritsReady,
  requireRecord,
  requiresExternalClassification,
  unresolvedConflict,
} from './procedure-case.mjs';
import { hearingEligible, procedureContext } from './procedure-context.mjs';
import { activeAppointment, individualMandates, mandated, officialAppointments } from './procedure-mandates.mjs';
import { consultations } from './proposals.mjs';
import { deliberationViewer } from './voting.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

function offerHearing(actions, manifest, policy) {
  actions.routePolicyIds.push(policy.policyId);
  (actions.hearingPolicies ??= []).push({
    policyId: policy.policyId,
    method: policy.method,
    authorityRoles: policy.authorityRoles,
    policyPin: routingPin(manifest, policy),
  });
}
function pendingHearing(current) {
  return current.caseKind !== 'APPEAL' && current.lifecycle === 'ROUTED' && current.admissibility === 'UNDECIDED';
}

/** @param {DeliberationStore} store */
export function individualReview(store, w, actor, id) {
  const { caseId, value: proposal } = requireRecord(store, w, 'decision-proposals', id);
  const ctx = procedureContext(store, w, actor, caseId, 'IssueDecision');
  const { current, policy, manifest } = ctx;
  requireValue(policy.method === 'INDIVIDUAL' && policy.policyId === proposal.procedurePolicyId, 'NOT_FOUND', 404);
  const { advice, missing } = consultations(store, w, ctx, proposal);
  const appointments = individualMandates(store, w, actor, ctx).map(({ appointmentId, generation, role }) => ({
    appointmentId,
    generation,
    role,
  }));
  let state = 'READY';
  if (store.readOnly) state = 'READ_ONLY';
  else if (!meritsReady(store, w, current)) state = 'CASE_DECIDED';
  else if (
    !hearingEligible(ctx) ||
    requiresExternalClassification(current, proposal) ||
    !hasDecisionBasis(proposal) ||
    current.lifecycle !== 'ROUTED' ||
    proposal.expectedCaseRevision !== current.caseRevision ||
    proposal.factsDigest !== current.caseDigest ||
    proposal.ruleManifestDigest !== digest(manifest)
  )
    state = 'CASE_STALE';
  else if (unresolvedConflict(store, w, caseId, actor.personId)) state = 'CONFLICT_REVIEW_REQUIRED';
  else if (!appointments.length) state = 'MANDATE_REQUIRED';
  else if (missing.length) state = 'CONSULTATION_REQUIRED';
  else if (advice.length > 64) state = 'CONSULTATION_LIMIT';
  else if (!decisionEffect(proposal).targetsCurrent(store, w, proposal, current, actor, ctx.manifest))
    state = 'OWNER_UNAVAILABLE';
  return {
    proposalId: id,
    caseId,
    personId: actor.personId,
    proposalDigest: proposal.proposalDigest,
    evidenceCutDigest: proposal.evidenceCutDigest,
    policyId: policy.policyId,
    policyRevision: policy.policyRevision,
    appointments,
    consultationIds: advice.map((row) => row.id),
    missingConsultationRoles: missing,
    state,
  };
}

/** @param {DeliberationStore} store */
export function appealDesk(store, w, actor, appeal) {
  let service = null;
  const decisionId = appeal.review.decisionId;
  try {
    const { canReview, recorders } = noticeContext(store, w, actor, appeal.source.caseId, decisionId);
    if (canReview || recorders.length) {
      const { statusRevision, noticeState, noticeIds } = requireRecord(store, w, 'decision-status', decisionId).value;
      service = { statusRevision, noticeState: noticeState ?? null, noticeIds };
    }
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'NOTICE_POLICY_UNAVAILABLE') throw error;
  }
  return { appealReview: appealInformation(appeal), appealSource: { ...appeal.source, service } };
}

/** @param {DeliberationStore} store */
export function procedureResource(store, w, actor, kind, id, revision) {
  const value = readRecord(store, w, actor, kind, id, revision);
  if (kind !== 'cases' || !value.relatedCaseIds.length) return value;
  const relatedCaseIds = value.relatedCaseIds.filter((linked) => {
    try {
      readRecord(store, w, actor, 'cases', linked);
      return true;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return false;
    }
  });
  return { ...value, relatedCaseIds };
}

/** @param {DeliberationStore} store */
export function routeOptions(store, w, actor, current) {
  const id = current.caseId;
  /** @type {Record<string, any>} */
  const actions = { routePolicyIds: [] };
  let policies;
  if (current.caseKind === 'APPEAL') {
    try {
      const appeal = appealBasis(store, w, actor, current);
      policies = [appeal.remandRule && confirmedAdmission(store, w, current) ? appeal.meritsPin : appeal.authority];
    } catch (error) {
      if (!(error instanceof ApiError) || ![403, 409].includes(error.status)) throw error;
      return actions;
    }
  } else {
    policies = store.db
      .prepare(
        `SELECT DISTINCT json_extract(p.value,'$.policyId') AS policyId
      FROM authority_registry a,json_each(a.record,'$.authorityPolicyPins') p WHERE a.workspace=? AND a.meet=?
      AND a.kind='rules' AND NOT EXISTS(SELECT 1 FROM authority_registry n WHERE n.workspace=a.workspace
        AND n.kind=a.kind AND n.id=a.id AND n.version>a.version) ORDER BY policyId`,
      )
      .all(w, actor.meetId);
  }
  for (const { policyId } of policies) {
    try {
      const { policy, appeal, manifest, appealMerits, admissionId } = procedureContext(
        store,
        w,
        actor,
        id,
        'RouteCase',
        policyId,
      );
      if (appeal) {
        Object.assign(actions, appealDesk(store, w, actor, appeal));
        if (appealMerits)
          actions.appealMeritsHandoff = {
            admissionDecisionId: admissionId,
            policyId,
            policyPin: routingPin(manifest, policy),
          };
        actions.routePolicyIds.push(policyId);
      } else if (policy.method !== 'EXTERNAL_RECORD_ONLY') offerHearing(actions, manifest, policy);
      else if (current.lifecycle === 'OPEN' && policy.referralAuthorities?.length) {
        actions.routePolicyIds.push(policyId);
        (actions.externalProcedures ??= []).push({
          policyId,
          referralAuthorities: policy.referralAuthorities,
          policyPin: routingPin(manifest, policy),
        });
      }
    } catch (error) {
      if (!(error instanceof ApiError) || ![403, 409].includes(error.status)) throw error;
    }
  }
  return actions;
}

/** @param {DeliberationStore} store */
export function caseDesk(store, w, actor, id) {
  const current = procedureResource(store, w, actor, 'cases', id);
  const decisionId = current.decisionHeadId;
  const decision = decisionId && requireRecord(store, w, 'decisions', decisionId).value;
  const status = decisionId && requireRecord(store, w, 'decision-status', decisionId).value;
  const reviewedRevision = decision?.proposal.expectedCaseRevision ?? '0';
  const variation = decision?.proposal.effects[0].payload.officeCopyDelivery;
  const correction =
    store.entries.available &&
    store.db
      .prepare(
        `SELECT entry_id FROM case_entries
    WHERE workspace=? AND case_id=? AND revision>? AND operation='RecordPartySubmission'
    AND json_extract(CAST(record_bytes AS TEXT),'$.submissionKind')='TRANSLATION'
    AND json_extract(CAST(record_bytes AS TEXT),'$.translation.translationRevision')!='1'
    ORDER BY revision DESC LIMIT 1`,
      )
      .get(w, id, BigInt(reviewedRevision));
  const rehearing = current.remandDecisionId && filedRemand(store.db, w, id);
  /** @type {Record<string, any>} */
  const actions = {
    ...(rehearing && {
      rehearingOrder: {
        decisionId: rehearing.decisionId,
        originalDecisionId: rehearing.originalDecisionId,
        unresolvedIssues: rehearing.unresolvedIssues,
      },
    }),
    ...(correction && { latestTranslationCorrectionId: correction.entry_id }),
    ...(status && { decisionEffectStatus: status.effectStatus }),
    ...(status?.noticeState && { noticeState: status.noticeState }),
    ...(variation && {
      officeCopyDelivery: {
        state: officeCopyDeliveryState(
          variation,
          status,
          store.clock(),
          variation.correction ? officeCopyInspectionTime(store.db, w, decision) : undefined,
        ),
        change: variation,
      },
    }),
    routePolicyIds: [],
    canLink: false,
    referralAuthorities: [],
    canCloseHandover: false,
    noticeIds: [],
    applicationBarrierId: null,
  };
  if (store.readOnly || current.lifecycle === 'CLOSED' || unresolvedConflict(store, w, id, actor.personId))
    return { ...current, deskActions: actions };
  if (
    current.lifecycle === 'OPEN' ||
    pendingHearing(current) ||
    (!current.appealAdmissionDecisionId && confirmedAdmission(store, w, current))
  )
    Object.assign(actions, routeOptions(store, w, actor, current));
  if (current.lifecycle !== 'OPEN') {
    let policy, bundle, appeal;
    try {
      ({ policy, bundle, appeal } = procedureContext(store, w, actor, id, 'ReadCase'));
      if (appeal) Object.assign(actions, appealDesk(store, w, actor, appeal));
    } catch (error) {
      if (!(error instanceof ApiError) || ![403, 409].includes(error.status)) throw error;
      return { ...current, deskActions: actions };
    }
    const can = (op) => mandated(store, w, actor.personId, current.scope, policy, op);
    const applied = !!status && isApplied(status);
    if (decisionId && (can('ConfirmDecisionApplication') || can('IssueDecision'))) {
      const outbox = requireRecord(store, w, 'decision-outbox', decisionId).value;
      if (outbox.entryInputs) {
        const changedEntryIds = outbox.entryInputs
          .filter((input) => {
            const receipt = outbox.entryReceipts[input.effectId];
            return (
              receipt?.status === 'APPLIED' &&
              !store.venueResults.matchesEntry(input, receipt.resultRevisionId, receipt.submissionId)
            );
          })
          .map((input) => input.entryId);
        actions.entryApplicationReview = { pendingEntryIds: status.pendingTargetIds, changedEntryIds };
      }
    }
    actions.canLink = can('LinkCases') && (!decisionId || applied);
    if (!appeal && can('ReferToExternalAuthority')) {
      if (!decisionId && policy.method === 'EXTERNAL_RECORD_ONLY' && !policy.requiredConsultationRoles.length)
        actions.referralAuthorities = policy.referralAuthorities ?? [];
      // A referral follows its applied, unstayed decision while it is under no review.
      else if (applied && status.reviewStatus === 'CURRENT' && isUnstayed(status)) {
        const effects = requireRecord(store, w, 'decisions', decisionId).value.proposal.effects;
        if (effects.length === 1 && effects[0].kind === 'REFERRAL_ONLY')
          actions.referralAuthorities = [effects[0].payload.externalAuthorityName];
      }
    }
    if (
      can('CloseProcedureCase') &&
      applied &&
      current.lifecycle === 'DECIDED' &&
      canCloseDecidedCase({
        venueResults: store.venueResults,
        current,
        status,
        decision: requireRecord(store, w, 'decisions', decisionId).value,
        outbox: requireRecord(store, w, 'decision-outbox', decisionId).value,
        bundle,
        hasOpenAppeal: (rid) => hasOpenAppeal(store, w, actor.meetId, rid),
      })
    ) {
      const withdrawal = decision.proposal.effects[0].payload.acceptedWithdrawal;
      if (withdrawal) actions.acceptedWithdrawal = withdrawal;
      else if (decisionClosure(decision) === 'INADMISSIBLE') actions.canCloseInadmissible = true;
      else actions.canCloseResolved = true;
      actions.applicationBarrierId = decisionId;
      actions.noticeIds = status.noticeIds;
    }
    if (
      can('CloseProcedureCase') &&
      current.lifecycle === 'REFERRED' &&
      current.referral?.caseRevision === current.caseRevision
    ) {
      if (decisionId) {
        const outbox = requireRecord(store, w, 'decision-outbox', decisionId).value;
        if (applicationConfirmed(decisionId, status, outbox) && outbox.applicationReceiptIds?.length === 1) {
          actions.canCloseHandover = true;
          actions.canCloseAfterReferral = !hasPendingReview(decision, status, bundle, (id) =>
            hasOpenAppeal(store, w, actor.meetId, id),
          );
          actions.noticeIds = status.noticeIds;
          actions.applicationBarrierId = outbox.applicationReceiptIds[0];
        }
      } else if (policy.method === 'EXTERNAL_RECORD_ONLY' && current.admissibility === 'UNDECIDED') {
        actions.canCloseHandover = true;
        actions.canCloseAfterReferral = true;
      }
    }
  }
  return { ...current, deskActions: validateRecord('CaseDeskActions', actions) };
}

/** @param {DeliberationStore} store */
export function readRecord(store, w, actor, kind, id, revision) {
  requireValue(store.available && publicKinds.includes(kind), 'NOT_FOUND', 404);
  requireValue(revision === undefined || kind === 'panels' || kind === 'advancements', 'INVALID_REVISION', 422);
  if (kind === 'individual-reviews') return individualReview(store, w, actor, id);
  /** @type {any} */
  const item =
    kind === 'cases'
      ? { caseId: id }
      : requireRecord(store, w, kind, id, revision === undefined ? null : BigInt(validateRecord('Counter', revision)));
  if (kind === 'advancements') {
    procedureContext(store, w, actor, item.caseId, 'ConfirmAdvancement', undefined, true);
    const status = requireRecord(store, w, 'decision-status', item.value.authorityDecisionId).value;
    return advancementState(store.db, w, item.value, status);
  }
  if (
    kind === 'external-verifications' ||
    (kind === 'decisions' && item.value.recordOrigin === 'VERIFIED_EXTERNAL_FACT')
  ) {
    const audit =
      kind === 'external-verifications'
        ? item
        : requireRecord(store, w, 'external-verifications', item.value.authority.externalVerificationId);
    requireValue(audit.caseId === item.caseId, 'NOT_FOUND', 404);
    const { current, canReview, recorders } = noticeContext(store, w, actor, item.caseId, audit.value.decisionId);
    if (canReview || (kind === 'decisions' && recorders.length)) return item.value;
    requireValue(
      audit.value.verifiedByPersonId === actor.personId && audit.value.verifiedByPrincipalId === actor.principalId,
      'MANDATE_REQUIRED',
      403,
    );
    const pin = audit.value.review.verifierAppointment;
    requireAppointment(
      store.db,
      { ...actor, appointmentId: pin.appointmentId, appointmentGeneration: pin.generation },
      current.scope,
      'VerifyExternalDecision',
      store.clock(),
      'MANDATE_REQUIRED',
    );
    return item.value;
  }
  if (['notices', 'decision-status', 'decisions', 'cases'].includes(kind)) {
    const { current } = assignedCase(store, w, actor, item.caseId);
    const decisionId = kind === 'cases' ? current.decisionHeadId : kind === 'notices' ? item.value.decisionId : id;
    if (decisionId) {
      const context = noticeContext(store, w, actor, item.caseId, decisionId);
      if (
        context.recorders.length ||
        context.canReview ||
        copyCorrectionAuthority(store, w, actor, current, context.decision).mandates.length
      )
        return kind === 'cases' ? current : item.value;
      requireValue(kind !== 'notices', 'MANDATE_REQUIRED', 403);
    }
  }
  if (kind === 'cases' && !procedureRecord(store.db, w, 'routing', id)) {
    const { current } = assignedCase(store, w, actor, id);
    requireValue(
      officialAppointments(store, w, current.scope).some(
        (a) =>
          a.personId === actor.personId &&
          activeAppointment(store, a, current.scope) &&
          a.eligibleFunctions.includes('RouteCase'),
      ),
      'MANDATE_REQUIRED',
      403,
    );
    return current;
  }
  let context;
  try {
    context = procedureContext(store, w, actor, item.caseId, kind === 'cases' ? 'ReadCase' : null);
  } catch (error) {
    if (kind !== 'cases' || !(error instanceof ApiError) || ![403, 409].includes(error.status)) throw error;
    const { current } = assignedCase(store, w, actor, item.caseId);
    if (error.status === 409 && current.referral && ['REFERRED', 'CLOSED'].includes(current.lifecycle)) {
      // Read the filed disposition under its adopted edition and the reader's present assignment.
      return procedureContext(store, w, actor, item.caseId, 'ReadCase', undefined, true).current;
    }
    if (
      current.caseKind === 'APPEAL' &&
      confirmedAdmission(store, w, current) &&
      routeOptions(store, w, actor, current).routePolicyIds.length
    )
      return current;
    if (!pendingHearing(current) || !routeOptions(store, w, actor, current).hearingPolicies?.length) throw error;
    return current;
  }
  const { current, policy } = context;
  if (kind === 'deliberations') return deliberationViewer(store, w, actor, context, item.value);
  if (kind === 'application-receipts')
    requireValue(
      ['RecordDecisionApplication', 'ConfirmDecisionApplication'].some((op) =>
        mandated(store, w, actor.personId, current.scope, policy, op),
      ),
      'MANDATE_REQUIRED',
      403,
    );
  if (kind === 'decisions' && !item.value.authority.ballotCutId) throw new ApiError(403, 'MANDATE_REQUIRED');
  if (kind === 'ballot-cuts' || kind === 'decisions') {
    const seal =
      kind === 'ballot-cuts'
        ? item.value
        : requireRecord(store, w, 'ballot-cuts', item.value.authority.ballotCutId).value;
    const panel = requireRecord(store, w, 'panels', seal.panelId, BigInt(seal.panelRevision)).value;
    const allowed = (op) => mandated(store, w, actor.personId, current.scope, policy, op);
    const mayAudit =
      allowed('IssueDecision') || (panel.chairPersonId === actor.personId && allowed('RecordCastingVote'));
    if (!mayAudit) {
      requireValue(
        kind === 'ballot-cuts' && seal.closedByPersonId === actor.personId && allowed('CloseBallot'),
        'MANDATE_REQUIRED',
        403,
      );
      const { ballots, outstandingPersonIds: _persons, outstandingReason: _reason, ...summary } = seal;
      return { ...summary, closedBallotIds: ballots.map((ballot) => ballot.ballotId).sort() };
    }
  }
  return kind === 'cases' ? current : item.value;
}

/** @param {DeliberationStore} store */
export function listProcedureResources(store, w, actor, kind, after, limit) {
  requireValue(
    publicKinds.includes(kind) && actor.permission === 'procedure-official' && actor.workspaceId === w,
    'NOT_FOUND',
    404,
  );
  const ids = [];
  if (!store.available || !actor.caseIds?.length) return ids;
  const storedKind = kind === 'individual-reviews' ? 'decision-proposals' : kind;
  const query =
    kind === 'cases'
      ? 'SELECT case_id AS id FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id>? AND case_id IN (SELECT value FROM json_each(?)) ORDER BY case_id'
      : 'SELECT DISTINCT id FROM procedure_records WHERE workspace=? AND kind=? AND id>? AND case_id IN (SELECT value FROM json_each(?)) ORDER BY id';
  for (const { id } of store.db
    .prepare(query)
    .iterate(w, kind === 'cases' ? actor.meetId : storedKind, after ?? '', JSON.stringify(actor.caseIds))) {
    try {
      procedureResource(store, w, actor, kind, id);
      ids.push(id);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
    }
    if (ids.length === limit) break;
  }
  return ids;
}
