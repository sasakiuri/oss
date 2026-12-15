// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { checkAdmissionReview } from './appeal-admission.mjs';
import {
  checkRemandProposal,
  filedRemand,
  releasedRemand,
  releasedRuling,
  reserveRehearing,
} from './appeal-remand.mjs';
import { checkFiledTimeRelief } from './archive-interval-accounting.mjs';
import { requireAppointment } from './authority-registry.mjs';
import {
  applicationConfirmed,
  canCloseDecidedCase,
  decisionClosure,
  checkCaseWithdrawal,
  hasDecisionClosure,
  hasPendingReview,
  recordCaseDisposition,
} from './case-disposition.mjs';
import { citedAtFreeze } from './case-entries.mjs';
import { applyDecisionEffects } from './decision-application.mjs';
import { historicalNoticePolicy, pinNoticePolicy, recordDecisionNotice } from './decision-notices.mjs';
import { effectiveAppointment } from './delegations.mjs';
import { readEntryCategoryCorrection } from './entry-category-correction.mjs';
import { entryOrder, recordEntryApplication } from './entry-decision-application.mjs';
import { externalDecisionAuthority } from './external-decision.mjs';
import { advancementState, filedAdvancement } from './filed-advancement.mjs';
import { checkSelectionWithdrawal } from './filed-selection-withdrawal.mjs';
import { verifyCorrectedCopy } from './notice-copy-correction.mjs';
import {
  checkOfficeCopyDelivery,
  officeCopyDeliveryState,
  officeCopyInspectionTime,
  verifyOfficeCopyInspection,
} from './office-copy-delivery.mjs';
import { checkOfficeHallBookings } from './office-hall-return.mjs';
import { checkOfficeRosterRuling, checkRosterIssue } from './office-roster-ruling.mjs';
import { checkOfficeTimetableReview } from './office-timetable-review.mjs';
import { applyPaperStay, reconcilePaperStay, stayedEffects } from './paper-effect-stays.mjs';
import { checkPartyHearing } from './party-hearing.mjs';
import { authorityPayloadDigest as digest, containsScope, receiptScopeKey } from './procedure-validation.mjs';
import { applyReconsideration } from './reconsideration.mjs';
import { resolveIssuedProcedure, resolveManifestPolicy, resolveRecordedProcedure } from './rule-manifest.mjs';
import { scheduledChanges } from './scheduled-runs.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

const publicKinds = [
  'advancements',
  'cases',
  'application-receipts',
  'evidence-cuts',
  'panels',
  'decision-proposals',
  'deliberations',
  'ballot-cuts',
  'individual-reviews',
  'decisions',
  'external-verifications',
  'decision-status',
  'consultations',
  'notices',
];
function requireValue(condition, code, status = 409) {
  if (!condition) throw new ApiError(status, code);
}
function distinct(ids) {
  return new Set(ids).size === ids.length;
}
function sameIds(a, b) {
  return distinct(a) && distinct(b) && isDeepStrictEqual([...a].sort(), [...b].sort());
}
function hashRecord(record, field) {
  const { [field]: _ignored, ...body } = record;
  return digest(body);
}

function appealInformation({ review, correctionAuthority, standing, automaticStay }) {
  return { ...review, correctionAuthority, standing, automaticStay };
}
function routingPin(manifest, policy) {
  return { manifestDigest: digest(manifest), policyRevision: policy.policyRevision };
}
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
function hearingEligible({ current, finalityReview, ordinaryAdmission }) {
  return (
    current.admissibility === 'ADMISSIBLE' ||
    ((finalityReview || ordinaryAdmission) && current.admissibility === 'UNDECIDED')
  );
}
function hasDecisionBasis(proposal) {
  return Boolean(
    proposal.findings.trim() &&
    proposal.reasoning.trim() &&
    proposal.ruleRefs.length > 0 &&
    proposal.ruleRefs.every((ref) => ref.edition.trim() && ref.clause.trim()),
  );
}
function checkPublicExtract(proposal, policy, native) {
  if (proposal.publicExtract)
    requireValue(
      native &&
        policy.publicExtractRule &&
        proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, policy.publicExtractRule)),
      'PUBLIC_EXTRACT_NOT_AUTHORIZED',
    );
}
function requiresExternalClassification(current, proposal) {
  return (
    current.caseKind === 'CLASSIFICATION_REFERRAL' && proposal.effects.some((effect) => effect.kind !== 'REFERRAL_ONLY')
  );
}

function finalityProposal(proposal, { current, finalityReview, appeal }) {
  const effect = proposal.effects[0];
  return (
    finalityReview &&
    proposal.effects.length === 1 &&
    effect.kind === 'SET_ADMISSIBILITY' &&
    effect.payload.caseId === current.caseId &&
    effect.payload.status === 'INADMISSIBLE' &&
    !effect.payload.admissionReview &&
    effect.payload.deadlineDispositionId === null &&
    hasDecisionBasis(proposal) &&
    proposal.ruleRefs.some((ref) => appeal.review.finalityRuleRefs.some((rule) => isDeepStrictEqual(rule, ref)))
  );
}

export class DeliberationStore {
  constructor(
    db,
    {
      entries,
      blobs,
      venueResults,
      exhibitionClocks,
      scheduledRuns,
      resolvePolicy,
      readOnly = false,
      ownerNodeId,
      ownerEpoch,
      clock = Date.now,
      onCaseRevision,
    },
  ) {
    Object.assign(this, {
      db,
      entries,
      blobs,
      resolvePolicy,
      scheduledRuns,
      venueResults,
      exhibitionClocks,
      readOnly,
      ownerNodeId,
      ownerEpoch,
      clock,
      onCaseRevision,
    });
    if (!readOnly)
      db.exec(`
      CREATE TABLE IF NOT EXISTS procedure_records (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
        actor TEXT NOT NULL, entered_at TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
        PRIMARY KEY(workspace,kind,id,version), FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS procedure_commands (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, command_id TEXT NOT NULL, person TEXT NOT NULL, principal TEXT NOT NULL,
        recorded_at TEXT NOT NULL, source_command BLOB NOT NULL, PRIMARY KEY(workspace,command_id),
        FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_procedure_command_update BEFORE UPDATE ON procedure_commands BEGIN SELECT RAISE(ABORT,'Immutable procedure command'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_procedure_command_delete BEFORE DELETE ON procedure_commands BEGIN SELECT RAISE(ABORT,'Immutable procedure command'); END;
      CREATE UNIQUE INDEX IF NOT EXISTS office_roster_edition ON procedure_records(workspace,json_extract(record,'$.meetId'),json_extract(record,'$.eventId'),json_extract(record,'$.teamId'),json_extract(record,'$.resultingRevision'))
        WHERE kind='office-roster-dispositions' AND json_extract(record,'$.disposition')='APPROVE_PROSPECTIVE_CHANGE';
      CREATE INDEX IF NOT EXISTS procedure_case_index ON procedure_records(workspace,case_id,kind,id);
      CREATE TABLE IF NOT EXISTS procedure_case_changes (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, revision INTEGER NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
        PRIMARY KEY(workspace,case_id,revision), FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_procedure_update BEFORE UPDATE ON procedure_records BEGIN SELECT RAISE(ABORT,'Immutable procedure record'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_procedure_delete BEFORE DELETE ON procedure_records BEGIN SELECT RAISE(ABORT,'Immutable procedure record'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_case_change_update BEFORE UPDATE ON procedure_case_changes BEGIN SELECT RAISE(ABORT,'Immutable case revision'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_case_change_delete BEFORE DELETE ON procedure_case_changes BEGIN SELECT RAISE(ABORT,'Immutable case revision'); END;
    `);
    this.available = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='procedure_records' AND type='table'").get();
  }
  #row(w, kind, id, revision = null) {
    requireValue(this.available, 'NOT_FOUND', 404);
    const row = this.db
      .prepare(
        'SELECT case_id,record,CAST(version AS TEXT) AS revision FROM procedure_records WHERE workspace=? AND kind=? AND id=? AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1',
      )
      .get(w, kind, id, revision, revision);
    requireValue(row, 'NOT_FOUND', 404);
    return { caseId: row.case_id, value: JSON.parse(row.record), version: row.revision };
  }
  #receipt(w, actor, id) {
    requireValue(
      actor.permission === 'procedure-official' &&
        actor.workspaceId === w &&
        actor.personId &&
        actor.caseIds?.includes(id),
      'NOT_FOUND',
      404,
    );
    const row = this.db
      .prepare('SELECT owner,record FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?')
      .get(w, actor.meetId, id);
    requireValue(row, 'NOT_FOUND', 404);
    return { owner: row.owner, current: this.entries.project(w, JSON.parse(row.record)) };
  }
  #assignments(w, scope, id, generation = null) {
    const rows = this.db
      .prepare(
        `SELECT record, EXISTS(SELECT 1 FROM authority_registry d WHERE d.workspace=a.workspace AND d.meet=a.meet
        AND d.kind='delegations' AND json_extract(d.record,'$.delegateAppointmentId')=a.id) AS delegated
        FROM authority_registry a WHERE workspace=? AND meet=? AND kind='appointments'
      AND (? IS NULL OR id=?) AND version=COALESCE(?, (SELECT MAX(version) FROM authority_registry b WHERE b.workspace=a.workspace AND b.kind=a.kind AND b.id=a.id))`,
      )
      .all(w, scope.meetId, id ?? null, id ?? null, generation);
    return rows.map(({ record, delegated }) => {
      const a = JSON.parse(record);
      return delegated && generation === null ? effectiveAppointment(this.db, w, a, scope, this.clock()) : a;
    });
  }
  #active(record, scope) {
    const now = this.clock();
    return (
      record &&
      Date.parse(record.validFrom) <= now &&
      now < Date.parse(record.validUntil) &&
      (!record.endedAt || now < Date.parse(record.endedAt)) &&
      containsScope(record.scope, scope)
    );
  }
  #authorized(w, person, scope, policy, operation) {
    const valid = this.#assignments(w, scope).filter((a) => a.personId === person && this.#active(a, scope));
    const caseRead = operation === 'ReadCase';
    return valid.some((a) => {
      if (
        (caseRead || !operation || operation === 'RecordConsultation') &&
        policy.requiredConsultationRoles.includes(a.role) &&
        a.eligibleFunctions.includes('RecordConsultation')
      )
        return true;
      if (!policy.authorityRoles.includes(a.role) || operation === 'RecordConsultation') return false;
      if (
        caseRead &&
        a.eligibleFunctions.some((f) => ['LinkCases', 'ReferToExternalAuthority', 'CloseProcedureCase'].includes(f))
      )
        return true;
      return operation && !caseRead
        ? a.eligibleFunctions.includes(operation)
        : a.eligibleFunctions.some((f) =>
            [
              'RouteCase',
              'FreezeCaseRecord',
              'ConstitutePanel',
              'DraftDecision',
              'RecordBallot',
              'IssueDecision',
              'VerifyExternalDecision',
              'OpenDeliberation',
              'CloseBallot',
              'RecordCastingVote',
              'ReplacePanelMember',
              'RecordConflictDeclaration',
              'ResolveConflictDeclaration',
              'RecordDecisionApplication',
              'ConfirmDecisionApplication',
            ].includes(f),
          );
    });
  }
  #route(w, caseId) {
    return this.#row(w, 'routing', caseId).value;
  }
  #change(w, current, patch, event) {
    const version = BigInt(current.caseRevision) + 1n;
    requireValue(version <= 9223372036854775807n, 'REVISION_EXHAUSTED');
    const record = {
      lifecycle: current.lifecycle,
      admissibility: current.admissibility,
      decisionHeadId: current.decisionHeadId,
      relatedCaseIds: current.relatedCaseIds,
      ...(current.referral && { referral: current.referral }),
      ...(current.closureRecord && { closureRecord: current.closureRecord }),
      ...(current.reconsideration && { reconsideration: current.reconsideration }),
      ...(current.appealAdmissionDecisionId && { appealAdmissionDecisionId: current.appealAdmissionDecisionId }),
      ...patch,
      caseRevision: String(version),
      caseDigest: digest({ previous: current.caseDigest, event }),
    };
    this.db
      .prepare('INSERT INTO procedure_case_changes VALUES (?,?,?,?)')
      .run(w, current.caseId, version, JSON.stringify(record));
    this.onCaseRevision?.({
      caseId: current.caseId,
      receiptNumber: current.receiptNumber,
      caseRevision: record.caseRevision,
      caseDigest: record.caseDigest,
    });
  }
  #save(w, caseId, kind, id, version, body, actor, previousCaseId = caseId) {
    const revision = BigInt(version);
    requireValue(revision <= 9223372036854775807n, 'REVISION_EXHAUSTED');
    const head = this.db
      .prepare(
        'SELECT case_id,CAST(version AS TEXT) AS rev FROM procedure_records WHERE workspace=? AND kind=? AND id=? ORDER BY version DESC LIMIT 1',
      )
      .get(w, kind, id);
    requireValue(
      !head || (head.case_id === previousCaseId && BigInt(head.rev) + 1n === revision),
      'RECORD_VERSION_CONFLICT',
    );
    const ref = publicKinds.includes(kind) ? resourceRef(kind, id) : null;
    if (ref)
      validateRecord(
        kind === 'deliberations' ? 'DeliberationRecord' : kind === 'ballot-cuts' ? 'SealedBallotCut' : ref.schemaId,
        body,
      );
    this.db
      .prepare('INSERT INTO procedure_records VALUES (?,?,?,?,?,?,?,?)')
      .run(w, caseId, kind, id, revision, actor.personId, new Date(this.clock()).toISOString(), JSON.stringify(body));
    return ref;
  }
  #unresolved(w, caseId, personId) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM procedure_records d WHERE d.workspace=? AND d.case_id=? AND d.kind='conflicts'
      AND json_extract(d.record,'$.personId')=? AND NOT EXISTS (
        SELECT 1 FROM procedure_records r WHERE r.workspace=d.workspace AND r.case_id=d.case_id AND r.kind='conflict-resolutions'
        AND r.id=d.id AND json_extract(r.record,'$.outcome')='NOT_RECUSED') LIMIT 1`,
      )
      .get(w, caseId, personId);
  }
  #members(w, scope, policy, panel, requireAttendance = true) {
    const appointments = panel.memberAppointmentIds.map((id) => this.#assignments(w, scope, id)[0]);
    requireValue(
      sameIds(
        panel.appointmentGenerations.map((x) => x.appointmentId),
        panel.memberAppointmentIds,
      ) &&
        appointments.every(
          (a) =>
            this.#active(a, scope) &&
            a.generation ===
              panel.appointmentGenerations.find((pin) => pin.appointmentId === a.appointmentId)?.generation &&
            policy.authorityRoles.includes(a.role),
        ),
      'APPOINTMENT_GENERATION_STALE',
    );
    const people = appointments.map((a) => a.personId);
    const remand = filedRemand(this.db, w, panel.caseId);
    if (remand)
      requireValue(
        people.every((person) => !remand.excludedPeople.includes(person) || panel.recusedPersonIds.includes(person)),
        'REMAND_PANEL_CONFLICT',
      );
    requireValue(
      distinct(people) &&
        distinct(panel.presentPersonIds) &&
        distinct(panel.recusedPersonIds) &&
        [...panel.presentPersonIds, ...panel.recusedPersonIds].every((id) => people.includes(id)),
      'PANEL_COMPOSITION_INVALID',
    );
    const eligible = appointments.filter(
      (a) => !panel.recusedPersonIds.includes(a.personId) && a.eligibleFunctions.includes('RecordBallot'),
    );
    requireValue(
      (!requireAttendance ||
        eligible.every(
          (a) => panel.conflictReviewedPersonIds.includes(a.personId) && !this.#unresolved(w, panel.caseId, a.personId),
        )) &&
        panel.conflictReviewedPersonIds.every((id) => people.includes(id)),
      'CONFLICT_REVIEW_REQUIRED',
    );
    const present = eligible.filter((a) => panel.presentPersonIds.includes(a.personId));
    requireValue(
      eligible.length >= policy.minimumDistinctMembers &&
        policy.requiredSeats.every((seat) => eligible.filter((a) => a.role === seat.role).length >= seat.count),
      'REQUIRED_SEAT_MISSING',
    );
    requireValue(!requireAttendance || present.length >= policy.quorumRequired, 'QUORUM_MISSING');
    requireValue(!panel.chairPersonId || present.some((a) => a.personId === panel.chairPersonId), 'CHAIR_INELIGIBLE');
    return { eligible, present };
  }
  #panelFor(w, ctx, deliberation) {
    const p = this.#row(w, 'panels', deliberation.panelId).value;
    requireValue(
      p.caseId === ctx.current.caseId &&
        p.panelRevision === deliberation.panelRevision &&
        p.policyRevision === ctx.policy.policyRevision,
      'PANEL_REVISION_STALE',
    );
    const proposal = this.#row(w, 'decision-proposals', deliberation.proposalId).value;
    requireValue(hasDecisionBasis(proposal), 'DECISION_BASIS_REQUIRED');
    requireValue(
      proposal.proposalDigest === deliberation.proposalDigest &&
        proposal.expectedCaseRevision === ctx.current.caseRevision &&
        proposal.evidenceCutDigest === p.evidenceCutDigest &&
        proposal.ruleManifestDigest === digest(ctx.manifest),
      'DELIBERATION_STALE',
    );
    return { panel: p, proposal, ...this.#members(w, ctx.current.scope, ctx.policy, p) };
  }
  #votingContext(w, ctx, deliberation) {
    const { panel, proposal, present, eligible } = this.#panelFor(w, ctx, deliberation);
    return { panel, proposal, present, eligible, advice: this.#advice(w, ctx, proposal) };
  }
  #consultations(w, ctx, proposal) {
    const advice = this.db
      .prepare(
        `SELECT id, record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='consultations'
      AND json_extract(record,'$.proposalDigest')=? ORDER BY id`,
      )
      .all(w, ctx.current.caseId, proposal.proposalDigest);
    const advisedRoles = new Set(advice.map((row) => JSON.parse(row.record).consultedRole));
    return { advice, missing: ctx.policy.requiredConsultationRoles.filter((role) => !advisedRoles.has(role)) };
  }
  #advice(w, ctx, proposal) {
    const { advice, missing } = this.#consultations(w, ctx, proposal);
    requireValue(!missing.length, 'CONSULTATION_MISSING');
    return advice;
  }
  #individualMandates(w, actor, { current, policy }) {
    if (
      policy.minimumDistinctMembers !== 1 ||
      policy.quorumRequired !== 1 ||
      policy.approvalMethod === 'DOCUMENTED_EXTERNAL'
    )
      return [];
    return this.#assignments(w, current.scope).filter(
      (app) =>
        app.personId === actor.personId &&
        this.#active(app, current.scope) &&
        app.eligibleFunctions.includes('IssueDecision') &&
        policy.authorityRoles.includes(app.role) &&
        policy.requiredSeats.every((seat) => seat.count === 1 && seat.role === app.role),
    );
  }
  #paperStaySource(w, actor, current, proposal, recorded = false) {
    const [effect] = proposal.effects,
      { target, payload } = effect;
    requireValue(
      current.caseKind === 'OTHER' &&
        proposal.effects.length === 1 &&
        effect.kind === 'SET_STAY' &&
        proposal.affectedTargets.length === 1 &&
        isDeepStrictEqual(proposal.affectedTargets[0], target) &&
        target.targetKind === 'PROCEDURE' &&
        target.targetId === payload.decisionId &&
        target.ownerNodeId === this.ownerNodeId &&
        target.ownerEpoch === this.ownerEpoch &&
        payload.appealCaseId &&
        payload.appealCaseId !== current.caseId,
      'STAY_TARGET_MISMATCH',
    );
    const { caseId, value: original } = this.#row(w, 'decisions', payload.decisionId);
    const source = this.#receipt(w, actor, caseId).current;
    const appeal = this.#receipt(w, actor, payload.appealCaseId).current;
    requireValue(
      caseId !== current.caseId &&
        appeal.caseKind === 'APPEAL' &&
        appeal.appealedDecisionId === original.decisionId &&
        containsScope(appeal.scope, current.scope) &&
        isDeepStrictEqual(source.scope, current.scope) &&
        original.recordOrigin === 'NATIVE_ISSUANCE' &&
        original.statusAtRecord === 'ISSUED' &&
        original.proposal.effects.every((e) => e.kind === 'MANUAL_OUTCOME_ONLY') &&
        payload.effectIds.every((id) => original.proposal.effects.some((e) => e.effectId === id)),
      'STAY_TARGET_MISMATCH',
    );
    const { manifest, bundle } = resolveIssuedProcedure(this.db, w, actor.meetId, original);
    const remedy = bundle.appealPolicies.find((p) => p.policyId === original.proposal.appealPolicyId);
    requireValue(
      remedy?.stayScopePolicyId === proposal.procedurePolicyId &&
        proposal.ruleManifestDigest === digest(manifest) &&
        remedy.automaticStay === 'NONE',
      'STAY_AUTHORITY_REQUIRED',
    );
    const sourceStatus = this.#row(w, 'decision-status', original.decisionId).value;
    const sourceOutbox = this.#row(w, 'decision-outbox', original.decisionId);
    const orders = sourceOutbox.value.paperStayOrders ?? [];
    if (!recorded) {
      requireValue(
        !this.#unresolved(w, caseId, actor.personId) && !this.#unresolved(w, appeal.caseId, actor.personId),
        'CONFLICT_REVIEW_REQUIRED',
      );
      requireValue(
        source.decisionHeadId === original.decisionId &&
          sourceStatus.currentHeadId === original.decisionId &&
          source.lifecycle === 'DECIDED' &&
          ['CURRENT', 'UNDER_APPEAL'].includes(sourceStatus.reviewStatus) &&
          sourceStatus.effectStatus === 'MANUAL_RECONCILIATION_REQUIRED' &&
          sourceStatus.statusRevision === target.expectedRevision &&
          isDeepStrictEqual(stayedEffects(orders), [...sourceStatus.stayedEffectIds].sort()),
        'TARGET_REVISION_STALE',
      );
      if (payload.status === 'STAY') {
        requireValue(appeal.lifecycle !== 'CLOSED', 'STAY_APPEAL_CLOSED');
        const settled = this.db
          .prepare(
            `SELECT 1 FROM procedure_records WHERE workspace=? AND case_id=? AND kind='application-receipts'
          AND json_extract(record,'$.decisionId')=? AND json_extract(record,'$.status')='APPLIED'
          AND json_extract(record,'$.effectId') IN (SELECT value FROM json_each(?)) LIMIT 1`,
          )
          .get(w, caseId, original.decisionId, JSON.stringify(payload.effectIds));
        requireValue(!settled, 'STAY_EFFECT_ALREADY_APPLIED');
      }
      applyPaperStay(orders, proposal.proposalId, payload);
    }
    return { source, original, sourceStatus, sourceOutbox, orders };
  }
  #reconsiderationSource(w, actor, current, proposal, { applied = false } = {}) {
    const [effect] = proposal.effects;
    const target = effect.target;
    requireValue(
      current.caseKind === 'RECONSIDERATION' &&
        proposal.effects.length === 1 &&
        effect.kind === 'AUTHORIZE_RECONSIDERATION' &&
        target.targetKind === 'PROCEDURE' &&
        target.targetId !== current.caseId &&
        target.ownerNodeId === this.ownerNodeId &&
        target.ownerEpoch === this.ownerEpoch,
      'RECONSIDERATION_TARGET_MISMATCH',
    );
    const { current: source } = this.#receipt(w, actor, target.targetId);
    const previous = this.#row(w, 'decisions', effect.payload.decisionId);
    const original = previous.value;
    requireValue(
      previous.caseId === source.caseId &&
        original.decisionId === source.decisionHeadId &&
        original.recordOrigin === 'NATIVE_ISSUANCE' &&
        original.proposal.effects.every((e) => ['MANUAL_OUTCOME_ONLY', 'SET_ENTRY_STATUS'].includes(e.kind)) &&
        isDeepStrictEqual(source.scope, proposal.scope) &&
        effect.payload.permittedScopeDigest === receiptScopeKey(source.scope) &&
        !this.#hasOpenAppeal(w, actor.meetId, original.decisionId),
      'RECONSIDERATION_SOURCE_MISMATCH',
    );
    const { bundle, manifest } = resolveIssuedProcedure(this.db, w, actor.meetId, original);
    const remedy = bundle.appealPolicies.find((p) => p.policyId === original.proposal.appealPolicyId);
    requireValue(
      remedy?.reconsiderationAuthorityPolicyId === proposal.procedurePolicyId &&
        proposal.ruleManifestDigest === digest(manifest) &&
        remedy.automaticStay === 'NONE',
      'RECONSIDERATION_AUTHORITY_REQUIRED',
    );
    const previousStatus = this.#row(w, 'decision-status', original.decisionId).value;
    requireValue(
      previousStatus.currentHeadId === original.decisionId &&
        !previousStatus.stayedEffectIds.length &&
        (applied && source.reconsideration
          ? previousStatus.reviewStatus === 'REVIEW_REQUIRED'
          : previousStatus.reviewStatus === 'CURRENT' &&
            !source.reconsideration &&
            source.caseRevision === target.expectedRevision &&
            (source.lifecycle === 'DECIDED' || hasDecisionClosure(source))),
      'TARGET_REVISION_STALE',
    );
    return { source, original, previousStatus };
  }
  #meritsReady(w, current) {
    if (!current.reconsideration) return !current.decisionHeadId;
    const { authorizationDecisionId, previousDecisionId } = current.reconsideration;
    const permit = this.#row(w, 'decision-status', authorizationDecisionId).value;
    return (
      current.lifecycle === 'ROUTED' &&
      current.decisionHeadId === previousDecisionId &&
      !this.#hasOpenAppeal(w, current.scope.meetId, previousDecisionId) &&
      permit.effectStatus === 'APPLIED' &&
      permit.currentHeadId === authorizationDecisionId &&
      permit.reviewStatus === 'CURRENT' &&
      !permit.stayedEffectIds.length
    );
  }
  #currentTargets(w, proposal, current, actor, manifest) {
    if (proposal.effects[0].kind === 'AUTHORIZE_TIME_RELIEF') {
      if (!this.exhibitionClocks?.owns(proposal)) return false;
      const filed = this.db
        .prepare(
          "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='exhibition-clock-papers' AND id=?",
        )
        .get(w, current.caseId, proposal.proposalId);
      if (!filed) return false;
      const papers = JSON.parse(filed.record);
      try {
        for (const effect of proposal.effects) this.exhibitionClocks.accounting(effect, papers[effect.effectId]);
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) return false;
        throw error;
      }
    }
    if (['AUTHORIZE_RECONSIDERATION', 'SET_STAY'].includes(proposal.effects[0].kind)) {
      try {
        if (proposal.effects[0].kind === 'SET_STAY') this.#paperStaySource(w, actor, current, proposal);
        else this.#reconsiderationSource(w, actor, current, proposal);
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) return false;
        throw error;
      }
    }
    if (proposal.effects[0].kind === 'SET_ENTRY_STATUS') {
      const frozen = this.#row(w, 'entry-decision-inputs', proposal.proposalId);
      return (
        frozen.caseId === current.caseId && isDeepStrictEqual(frozen.value, this.venueResults?.decisionInputs(proposal))
      );
    }
    const changes = scheduledChanges(proposal);
    if (changes) {
      try {
        this.scheduledRuns.checkOrder(proposal, current, manifest, changes);
        return true;
      } catch (error) {
        if (error instanceof ApiError && [404, 409].includes(error.status)) return false;
        throw error;
      }
    }
    // The local case revision establishes the head of this procedure only.
    return proposal.affectedTargets.every(
      (t) =>
        t.targetKind === 'PROCEDURE' &&
        t.targetId === current.caseId &&
        t.ownerNodeId === this.ownerNodeId &&
        t.ownerEpoch === this.ownerEpoch &&
        t.expectedRevision === current.caseRevision,
    );
  }
  #individualReview(w, actor, id) {
    const { caseId, value: proposal } = this.#row(w, 'decision-proposals', id);
    const ctx = this.#context(w, actor, caseId, 'IssueDecision');
    const { current, policy, manifest } = ctx;
    requireValue(policy.method === 'INDIVIDUAL' && policy.policyId === proposal.procedurePolicyId, 'NOT_FOUND', 404);
    const { advice, missing } = this.#consultations(w, ctx, proposal);
    const appointments = this.#individualMandates(w, actor, ctx).map(({ appointmentId, generation, role }) => ({
      appointmentId,
      generation,
      role,
    }));
    let state = 'READY';
    if (this.readOnly) state = 'READ_ONLY';
    else if (!this.#meritsReady(w, current)) state = 'CASE_DECIDED';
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
    else if (this.#unresolved(w, caseId, actor.personId)) state = 'CONFLICT_REVIEW_REQUIRED';
    else if (!appointments.length) state = 'MANDATE_REQUIRED';
    else if (missing.length) state = 'CONSULTATION_REQUIRED';
    else if (advice.length > 64) state = 'CONSULTATION_LIMIT';
    else if (!this.#currentTargets(w, proposal, current, actor, ctx.manifest)) state = 'OWNER_UNAVAILABLE';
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
  #votes(w, meeting) {
    const events = this.db
      .prepare(
        "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='ballots' AND json_extract(record,'$.proposalDigest')=? AND json_extract(record,'$.panelRevision')=? AND json_extract(record,'$.panelId')=? ORDER BY rowid",
      )
      .all(w, meeting.caseId, meeting.proposalDigest, meeting.panelRevision, meeting.panelId)
      .map((row) => JSON.parse(row.record));
    return new Map(events.map((v) => [v.personId, v]));
  }
  #viewer(w, actor, ctx, meeting) {
    const { policy, current } = ctx;
    const votes = this.#votes(w, meeting);
    const own = votes.get(actor.personId);
    const panel = this.#row(w, 'panels', meeting.panelId).value;
    const viewer = {
      personId: actor.personId,
      attendance: {
        panelRevision: panel.panelRevision,
        recordedPresent: panel.presentPersonIds.includes(actor.personId),
        recused: panel.recusedPersonIds.includes(actor.personId),
        presentCount: panel.presentPersonIds.length,
      },
      myBallot: own ? { ballotId: own.ballotId, choice: own.choice } : null,
      canVote: false,
      canClose: false,
      allowAbstain: policy.abstentionHandling !== 'NOT_PERMITTED',
      requiresOutstandingReason: false,
      closedBallotIds: [],
    };
    if (meeting.closedCutId) {
      viewer.closedBallotIds = this.#row(w, 'ballot-cuts', meeting.closedCutId)
        .value.ballots.map((ballot) => ballot.ballotId)
        .sort();
    } else if (
      !this.readOnly &&
      hearingEligible(ctx) &&
      this.#meritsReady(w, current) &&
      !this.#unresolved(w, current.caseId, actor.personId)
    ) {
      try {
        const { present } = this.#votingContext(w, ctx, meeting);
        const active = present.find((appointment) => appointment.personId === actor.personId);
        viewer.canVote =
          Boolean(active?.eligibleFunctions.includes('RecordBallot')) &&
          (!own || policy.ballotReplacement === 'BEFORE_CLOSE');
        const outstanding = present.some((appointment) => !votes.has(appointment.personId));
        viewer.canClose =
          this.#authorized(w, actor.personId, current.scope, policy, 'CloseBallot') &&
          (!outstanding || policy.outstandingBallots === 'ALLOW_DOCUMENTED_CLOSE');
        viewer.requiresOutstandingReason = viewer.canClose && outstanding;
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
      }
    }
    return { ...meeting, viewer };
  }
  #checkCaseEffect(w, ctx, proposal) {
    if (requiresExternalClassification(ctx.current, proposal))
      throw new ApiError(
        409,
        'EXTERNAL_CLASSIFICATION_REQUIRED',
        'Refer the request to the classification authority. File its written determination as external decision evidence.',
      );
    if (ctx.appealMerits) {
      requireValue(hasDecisionBasis(proposal), 'DECISION_BASIS_REQUIRED');
      checkRemandProposal(ctx, proposal, (hash) => citedAtFreeze(this.db, w, ctx.current, proposal, hash));
    } else if (ctx.ordinaryAdmission) {
      const [effect] = proposal.effects;
      requireValue(
        proposal.effects.length === 1 && effect.kind === 'SET_ADMISSIBILITY' && hasDecisionBasis(proposal),
        'EFFECT_UNAVAILABLE',
      );
      checkAdmissionReview(effect.payload, ctx.current, ctx.appeal, (hash) =>
        citedAtFreeze(this.db, w, ctx.current, proposal, hash),
      );
    } else if (ctx.appeal) requireValue(finalityProposal(proposal, ctx), 'EFFECT_UNAVAILABLE');
  }

  #appealBasis(w, actor, current) {
    const row =
      current.appealedDecisionId &&
      this.db
        .prepare(
          `SELECT d.case_id,d.record,json_extract(r.record,'$.receiptNumber') AS receiptNumber FROM procedure_records d
      JOIN case_receipts r ON r.workspace=d.workspace AND r.case_id=d.case_id
      WHERE d.workspace=? AND r.meet_id=? AND d.kind='decisions' AND d.id=?`,
        )
        .get(w, actor.meetId, current.appealedDecisionId);
    requireValue(row && actor.caseIds.includes(row.case_id), 'APPEAL_TARGET_REVIEW_REQUIRED');
    const original = JSON.parse(row.record);
    requireValue(containsScope(original.proposal.scope, current.scope), 'APPEAL_SCOPE_REVIEW_REQUIRED');
    const { manifest, bundle } = resolveIssuedProcedure(this.db, w, actor.meetId, original);
    const remedy = bundle.appealPolicies.find((p) => p.policyId === original.proposal.appealPolicyId);
    const authority =
      remedy && manifest.authorityPolicyPins.find((pin) => pin.policyId === remedy.admissibilityAuthorityPolicyId);
    requireValue(authority && containsScope(remedy.scope, current.scope), 'APPEAL_PROCEDURE_UNAVAILABLE');
    const deadlinePolicy =
      bundle.deadlinePolicies.find((policy) => policy.policyId === remedy.deadlinePolicyId) ?? null;
    requireValue(!remedy.deadlinePolicyId || deadlinePolicy, 'APPEAL_PROCEDURE_UNAVAILABLE');
    let correctionAuthority = null;
    if (remedy.correctionAuthorityPolicyId) {
      const correction = resolveManifestPolicy(this.db, w, actor.meetId, manifest, remedy.correctionAuthorityPolicyId);
      requireValue(containsScope(correction.scope, current.scope), 'APPEAL_PROCEDURE_UNAVAILABLE');
      const { policyId, policyRevision, authorityRoles } = correction;
      correctionAuthority = { policyId, policyRevision, authorityRoles };
    }
    const originalStatus = this.#row(w, 'decision-status', original.decisionId).value;
    const sourceCase = this.#receipt(w, actor, row.case_id).current;
    return {
      authority,
      original,
      remandRule: remedy.remandRule,
      meritsPin: manifest.authorityPolicyPins.find((pin) => pin.policyId === remedy.meritsAuthorityPolicyId),
      rehearingPin: manifest.authorityPolicyPins.find((pin) => pin.policyId === remedy.remandRule?.rehearingPolicyId),
      rehearingPolicy:
        remedy.remandRule &&
        resolveManifestPolicy(this.db, w, actor.meetId, manifest, remedy.remandRule.rehearingPolicyId),
      sourceCurrent:
        sourceCase.decisionHeadId === original.decisionId &&
        originalStatus.currentHeadId === original.decisionId &&
        ['CURRENT', 'UNDER_APPEAL'].includes(originalStatus.reviewStatus),
      feePolicyRef: remedy.feePolicyRef,
      source: { caseId: row.case_id, receiptNumber: row.receiptNumber, deadlinePolicy },
      correctionAuthority,
      standing: remedy.standing,
      automaticStay: remedy.automaticStay,
      review: {
        decisionId: original.decisionId,
        decisionRevision: original.decisionRevision,
        issuedManifestDigest: original.proposal.ruleManifestDigest,
        appealPolicyId: remedy.policyId,
        admissibilityAuthorityPolicyId: authority.policyId,
        ordinaryAppealAllowed: remedy.ordinaryAppealAllowed,
        finalityRuleRefs: remedy.finalityRuleRefs,
      },
    };
  }
  #confirmedAdmission(w, current) {
    if (current.caseKind !== 'APPEAL' || current.admissibility !== 'ADMISSIBLE') return null;
    const id = current.appealAdmissionDecisionId ?? current.decisionHeadId;
    if (!id || !releasedRuling(this.db, w, id)) return null;
    const { caseId, value } = this.#row(w, 'decisions', id);
    const [effect] = value.proposal.effects;
    return caseId === current.caseId &&
      value.recordOrigin === 'NATIVE_ISSUANCE' &&
      effect.kind === 'SET_ADMISSIBILITY' &&
      effect.payload.status === 'ADMISSIBLE' &&
      effect.payload.admissionReview &&
      value.appealReview?.decisionId === current.appealedDecisionId
      ? id
      : null;
  }
  #appealDesk(w, actor, appeal) {
    let service = null;
    const decisionId = appeal.review.decisionId;
    try {
      const { canReview, recorders } = this.#noticeContext(w, actor, appeal.source.caseId, decisionId);
      if (canReview || recorders.length) {
        const { statusRevision, noticeState, noticeIds } = this.#row(w, 'decision-status', decisionId).value;
        service = { statusRevision, noticeState: noticeState ?? null, noticeIds };
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'NOTICE_POLICY_UNAVAILABLE') throw error;
    }
    return { appealReview: appealInformation(appeal), appealSource: { ...appeal.source, service } };
  }
  #context(w, actor, id, operation, policyId, recordedRead = false) {
    const ctx = this.#receipt(w, actor, id);
    const route = operation === 'RouteCase' ? null : this.#route(w, id);
    const { manifest, policy, bundle } = recordedRead
      ? resolveRecordedProcedure(this.db, w, actor.meetId, route)
      : this.resolvePolicy(w, actor.meetId, policyId ?? route.policyId);
    const appeal = ctx.current.caseKind === 'APPEAL' ? this.#appealBasis(w, actor, ctx.current) : null;
    const meritsRoute =
      appeal?.remandRule &&
      (ctx.current.appealAdmissionDecisionId || (operation === 'RouteCase' && ctx.current.decisionHeadId));
    const admissionId = meritsRoute && this.#confirmedAdmission(w, ctx.current);
    const appealMerits = Boolean(meritsRoute && admissionId && appeal.sourceCurrent);
    if (meritsRoute) requireValue(appealMerits, 'APPEAL_MERITS_HANDOFF_REQUIRED');
    const remand = ctx.current.remandDecisionId && filedRemand(this.db, w, id);
    if (remand)
      requireValue(
        remand.policyPin.policyId === policy.policyId &&
          remand.policyPin.policyDigest === digest(policy) &&
          releasedRemand(this.db, w, remand),
        'REMAND_HEARING_AUTHORITY_REQUIRED',
      );
    const finalityReview = Boolean(
      appeal &&
      !appeal.review.ordinaryAppealAllowed &&
      appeal.review.finalityRuleRefs.length &&
      isDeepStrictEqual(route?.appealReview, appeal.review) &&
      ['PANEL', 'INDIVIDUAL'].includes(policy.method) &&
      policy.permittedEffectKinds.includes('SET_ADMISSIBILITY'),
    );
    const ordinaryAdmission = Boolean(
      appeal?.review.ordinaryAppealAllowed &&
      isDeepStrictEqual(route?.appealReview, appeal.review) &&
      policy.decisionKind === 'APPEAL' &&
      ['PANEL', 'INDIVIDUAL'].includes(policy.method) &&
      policy.permittedEffectKinds.includes('SET_ADMISSIBILITY'),
    );
    if (appeal) {
      requireValue(
        (appealMerits ? appeal.meritsPin : appeal.authority)?.policyId === policy.policyId &&
          (appealMerits ? appeal.meritsPin : appeal.authority)?.policyDigest === digest(policy),
        'APPEAL_JURISDICTION_MISMATCH',
      );
      if (
        operation &&
        !['RouteCase', 'ReadCase', 'LinkCases', 'RecordConflictDeclaration', 'ResolveConflictDeclaration'].includes(
          operation,
        ) &&
        ((!finalityReview && !ordinaryAdmission && !appealMerits) ||
          operation === 'ReferToExternalAuthority' ||
          (operation === 'CloseProcedureCase' && !(finalityReview && ctx.current.admissibility === 'INADMISSIBLE')) ||
          ((ordinaryAdmission || appealMerits) && operation === 'VerifyExternalDecision'))
      )
        throw new ApiError(409, 'APPEAL_ADMISSIBILITY_REVIEW_REQUIRED');
    }
    requireValue(
      manifest.activation === 'VERIFIED_FOR_EVENT' &&
        containsScope(policy.scope, ctx.current.scope) &&
        containsScope(manifest.scope, ctx.current.scope) &&
        containsScope(bundle.scope, ctx.current.scope) &&
        (appeal || policy.decisionKind === ctx.current.caseKind) &&
        (policy.method === 'PANEL' ||
          (policy.method === 'INDIVIDUAL' &&
            !['ConstitutePanel', 'ReplacePanelMember', 'RecordBallot', 'CloseBallot', 'RecordCastingVote'].includes(
              operation,
            )) ||
          (policy.method === 'EXTERNAL_RECORD_ONLY' &&
            [
              'ReadCase',
              'RouteCase',
              'LinkCases',
              'ReferToExternalAuthority',
              'CloseProcedureCase',
              'RecordConflictDeclaration',
              'ResolveConflictDeclaration',
            ].includes(operation))),
      'JURISDICTION_MISMATCH',
    );
    if (route)
      requireValue(
        route.manifestDigest === digest(manifest) && route.policyRevision === policy.policyRevision,
        'ROUTING_STALE',
      );
    requireValue(this.#authorized(w, actor.personId, ctx.current.scope, policy, operation), 'MANDATE_REQUIRED', 403);
    return {
      ...ctx,
      manifest,
      policy,
      bundle,
      route,
      appeal,
      finalityReview,
      ordinaryAdmission,
      appealMerits,
      admissionId,
      remand,
    };
  }
  apply(w, actor, cmd, bytes = Buffer.from(JSON.stringify(cmd))) {
    requireValue(!this.readOnly, 'READ_ONLY_MODE', 403);
    if (this.db.isTransaction) return this.#command(w, actor, cmd, bytes);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.#command(w, actor, cmd, bytes);
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
  }
  #noticeContext(w, actor, caseId, decisionId) {
    const { current } = this.#receipt(w, actor, caseId);
    const item = this.#row(w, 'decisions', decisionId);
    requireValue(item.caseId === caseId, 'NOT_FOUND', 404);
    const decision = item.value;
    const snapshot = this.db
      .prepare(
        "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='decision-notice-policy' AND id=?",
      )
      .get(w, caseId, decisionId);
    const pin = snapshot ? JSON.parse(snapshot.record) : historicalNoticePolicy(this.db, w, decision, current);
    const mandates = this.#assignments(w, current.scope).filter(
      (a) => a.personId === actor.personId && this.#active(a, current.scope),
    );
    const recorders = mandates.filter(
      (a) =>
        (a.role === 'CLERK' || pin.authorityRoles.includes(a.role)) &&
        a.eligibleFunctions.includes('RecordDecisionNotice'),
    );
    const canReview = mandates.some(
      (a) => pin.authorityRoles.includes(a.role) && a.eligibleFunctions.includes('IssueDecision'),
    );
    return { decision, pin, current, recorders, canReview };
  }
  #copyCorrectionAuthority(w, actor, current, decision) {
    const unavailable = { policy: null, mandates: [] };
    if (decision.recordOrigin !== 'NATIVE_ISSUANCE' || current.decisionHeadId !== decision.decisionId)
      return unavailable;
    let policy;
    try {
      const { manifest, bundle } = resolveIssuedProcedure(this.db, w, actor.meetId, decision);
      const remedy = bundle.appealPolicies.find((p) => p.policyId === decision.proposal.appealPolicyId);
      if (!remedy?.correctionAuthorityPolicyId || !containsScope(remedy.scope, current.scope)) return unavailable;
      policy = resolveManifestPolicy(this.db, w, actor.meetId, manifest, remedy.correctionAuthorityPolicyId);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) return unavailable;
      throw e;
    }
    if (
      policy.method !== 'INDIVIDUAL' ||
      policy.requiredConsultationRoles.length ||
      !containsScope(policy.scope, current.scope)
    )
      return unavailable;
    const mandates = this.#unresolved(w, current.caseId, actor.personId)
      ? []
      : this.#individualMandates(w, actor, { current, policy }).filter((a) =>
          a.eligibleFunctions.includes('RecordDecisionNotice'),
        );
    return { policy, mandates };
  }
  #notice(w, actor, cmd, bytes) {
    const notice = cmd.payload.notice,
      { caseId, decisionId, service } = notice;
    requireValue(caseId && decisionId && service, 'NOTICE_SERVICE_REQUIRED', 422);
    requireValue([caseId, decisionId, notice.noticeId].includes(cmd.targetId), 'COMMAND_TARGET_MISMATCH', 422);
    const { decision, pin, current, recorders } = this.#noticeContext(w, actor, caseId, decisionId);
    if (service.copyCorrection) {
      const { policy, mandates } = this.#copyCorrectionAuthority(w, actor, current, decision);
      requireValue(
        policy &&
          policy.policyId === service.copyCorrection.authorityPolicyId &&
          policy.policyRevision === service.copyCorrection.policyRevision,
        'CORRECTION_AUTHORITY_UNAVAILABLE',
      );
      requireValue(
        mandates.some(
          (a) => a.appointmentId === service.recordingAppointmentId && a.generation === service.appointmentGeneration,
        ),
        'CORRECTION_MANDATE_REQUIRED',
        403,
      );
    } else {
      requireValue(
        recorders.some(
          (a) => a.appointmentId === service.recordingAppointmentId && a.generation === service.appointmentGeneration,
        ),
        'NOTICE_MANDATE_REQUIRED',
        403,
      );
    }
    this.db
      .prepare('INSERT INTO procedure_commands VALUES (?,?,?,?,?,?,?)')
      .run(w, caseId, cmd.commandId, actor.personId, actor.principalId, new Date(this.clock()).toISOString(), bytes);
    const status = this.#row(w, 'decision-status', decisionId).value,
      outbox = this.#row(w, 'decision-outbox', decisionId);
    const previous = this.db
      .prepare(
        "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='notices' AND json_extract(record,'$.decisionId')=? ORDER BY rowid",
      )
      .all(w, caseId, decisionId)
      .map((row) => JSON.parse(row.record));
    if (service.copyCorrection) {
      requireValue(
        status.reviewStatus === 'CURRENT' && status.currentHeadId === decisionId && !status.stayedEffectIds.length,
        'DECISION_NOT_CURRENT',
      );
      verifyCorrectedCopy(notice, decision, previous, (hash) =>
        this.blobs.content(w, actor.principalId, hash, decision.proposal.scope),
      );
    }
    const issuedThrough =
      decision.recordOrigin === 'VERIFIED_EXTERNAL_FACT'
        ? this.#row(w, 'external-verifications', decision.authority.externalVerificationId).value.review.decisionThrough
        : decision.issuedAt.occurredAt;
    if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='publication_postings'").get()) {
      requireValue(
        !this.db.prepare('SELECT 1 FROM publication_postings WHERE workspace=? AND id=?').get(w, notice.noticeId),
        'NOTICE_ID_CONFLICT',
      );
    }
    return recordDecisionNotice({
      issuedThrough,
      notice,
      decision,
      pin,
      previous,
      status,
      outbox: outbox.value,
      outboxRevision: outbox.version,
      verifyBlob: (hash) => this.blobs.content(w, actor.principalId, hash, decision.proposal.scope),
      save: (kind, id, rev, body) => this.#save(w, caseId, kind, id, rev, body, actor),
      personId: actor.personId,
      now: this.clock(),
    });
  }
  #entryContext(actor, decisionId, entryId) {
    const w = actor.workspaceId;
    const { caseId, value: decision } = this.#row(w, 'decisions', decisionId);
    const outbox = this.#row(w, 'decision-outbox', decision.decisionId);
    const status = this.#row(w, 'decision-status', decision.decisionId).value;
    const source = this.db.prepare('SELECT record FROM case_receipts WHERE workspace=? AND case_id=?').get(w, caseId);
    const current = this.entries.project(w, JSON.parse(source.record));
    const { proposal } = decision;
    requireValue(
      outbox.value.entryInputs?.some(
        (input) =>
          input.entryId === entryId &&
          input.scopeId === actor.scopeId &&
          input.venueId === actor.venueId &&
          isDeepStrictEqual(input.resultOwner, actor.resultOwner),
      ),
      'NOT_FOUND',
      404,
    );
    const { policy, bundle, manifest } = this.resolvePolicy(w, actor.meetId, proposal.procedurePolicyId);
    requireValue(
      decision.statusAtRecord === 'ISSUED' &&
        decision.recordOrigin === 'NATIVE_ISSUANCE' &&
        current.lifecycle === 'DECIDED' &&
        current.admissibility === 'ADMISSIBLE' &&
        current.decisionHeadId === decision.decisionId &&
        current.caseRevision === String(BigInt(proposal.expectedCaseRevision) + 1n) &&
        status.reviewStatus === 'CURRENT' &&
        status.currentHeadId === decision.decisionId &&
        !status.stayedEffectIds.length &&
        !this.#unresolved(w, caseId, actor.personId) &&
        digest(manifest) === proposal.ruleManifestDigest &&
        policy.permittedEffectKinds.includes('SET_ENTRY_STATUS') &&
        bundle.appealPolicies.some((p) => p.policyId === proposal.appealPolicyId && p.automaticStay === 'NONE'),
      'DECISION_NOT_CURRENT',
    );
    requireAppointment(
      this.db,
      actor,
      this.venueResults.plans.get(actor.scopeId).scope,
      'RecordDecisionApplication',
      this.clock(),
      'TARGET_OWNER_MANDATE_REQUIRED',
    );
    return { caseId, decision, outbox, status };
  }
  signedEntryOrder(actor, decisionId, entryId) {
    const keys = this.venueResults.config.venueRecordKeys;
    requireValue(
      keys && actor.permission === 'venue-result-submitter' && this.venueResults.assigned(actor, actor.scopeId),
      'NOT_FOUND',
      404,
    );
    const { decision, outbox } = this.#entryContext(actor, decisionId, entryId);
    const input = outbox.value.entryInputs.find((i) => i.entryId === entryId);
    const applied = outbox.value.entryReceipts[input.effectId];
    const baseline = applied?.status === 'APPLIED' ? applied : input;
    requireValue(
      this.venueResults.matchesEntry(input, baseline.resultRevisionId, baseline.submissionId),
      'TARGET_REVISION_STALE',
    );
    return this.#signEntryOrder(actor, decision, outbox.value, input.effectId);
  }
  #signEntryOrder(actor, decision, outbox, effectId) {
    const priorDecisions = [];
    let revision = decision;
    while (revision.supersedesDecisionId) {
      const prior = this.#row(actor.workspaceId, 'decisions', revision.supersedesDecisionId).value;
      requireValue(
        prior.proposal.caseId === decision.proposal.caseId &&
          BigInt(prior.decisionRevision) + 1n === BigInt(revision.decisionRevision),
        'ENTRY_ORDER_LINEAGE_INVALID',
      );
      priorDecisions.push({ decisionId: prior.decisionId, proposalDigest: prior.proposal.proposalDigest });
      revision = prior;
    }
    requireValue(revision.decisionRevision === '1', 'ENTRY_ORDER_LINEAGE_INVALID');
    return this.venueResults.config.venueRecordKeys.issue({
      ...(priorDecisions.length > 0 && { priorDecisions: priorDecisions.reverse() }),
      workspaceId: actor.workspaceId,
      meetId: actor.meetId,
      ...entryOrder(decision, outbox, effectId),
    });
  }
  recordEntryApplications(edition, entries, actor) {
    for (const row of entries.values()) {
      const receipt = row.decisionApplication;
      if (row.issuedOrder && !receipt) throw new ApiError(422, 'APPLICATION_RECEIPT_REQUIRED');
      if (!receipt) continue;
      const w = edition.workspaceId;
      if (row.issuedOrder && this.venueResults.config.venueRecordKeys?.isLocal(edition.resultOwner)) {
        this.venueResults.applyIssuedOrder(edition, row, actor);
        continue;
      }
      const { caseId, decision, outbox, status } = this.#entryContext(actor, receipt.decisionId, row.entryId);
      if (this.venueResults.config.venueRecordKeys?.requiresOwner(edition.resultOwner)) {
        requireValue(
          row.issuedOrder &&
            isDeepStrictEqual(row.issuedOrder, this.#signEntryOrder(actor, decision, outbox.value, receipt.effectId)),
          'ENTRY_ORDER_MISMATCH',
        );
      } else requireValue(!row.issuedOrder, 'UNREGISTERED_ENTRY_ORDER');
      recordEntryApplication({
        edition,
        row,
        decision,
        status,
        outbox: outbox.value,
        venues: this.venueResults,
        read: (kind, id) => this.#row(w, kind, id).value,
        save: (kind, id, version, value) =>
          this.#save(w, caseId, kind, id, version ?? BigInt(outbox.version) + 1n, value, actor),
      });
    }
  }
  #applyDecision(w, actor, cmd, bytes) {
    const rid = cmd.payload.decisionId ?? cmd.payload.receipt.decisionId;
    const { caseId, value: decision } = this.#row(w, 'decisions', rid);
    requireValue(cmd.targetId === caseId || cmd.targetId === rid, 'COMMAND_TARGET_MISMATCH', 422);
    const ctx = this.#context(w, actor, caseId, cmd.operation);
    const { current, manifest } = ctx;
    let { policy, bundle } = ctx;
    this.#checkCaseEffect(w, ctx, decision.proposal);
    requireValue(!this.#unresolved(w, caseId, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
    const get = (kind, id) => {
      const row = this.#row(w, kind, id);
      requireValue(row.caseId === caseId, 'NOT_FOUND', 404);
      return row.value;
    };
    const currentManifestDigest = digest(manifest);
    if (decision.recordOrigin === 'VERIFIED_EXTERNAL_FACT') {
      const audit = get('external-verifications', decision.authority.externalVerificationId);
      requireValue(
        audit.decisionId === rid &&
          audit.proposalDigest === decision.proposal.proposalDigest &&
          audit.verifiedByPersonId === decision.recordedByPersonId &&
          audit.reviewingPolicyId === policy.policyId &&
          audit.reviewingPolicyRevision === policy.policyRevision &&
          audit.reviewingManifestDigest === currentManifestDigest,
        'EXTERNAL_AUTHORITY_STALE',
      );
      requireValue(
        decision.proposal.effects.every((e) => policy.permittedEffectKinds.includes(e.kind)),
        'EFFECT_UNAVAILABLE',
      );
      if (
        decision.proposal.ruleManifestDigest !== currentManifestDigest ||
        decision.authority.policyId !== policy.policyId
      )
        ({ policy, bundle } = resolveIssuedProcedure(this.db, w, actor.meetId, decision));
    } else requireValue(decision.proposal.ruleManifestDigest === currentManifestDigest, 'ROUTING_STALE');
    requireValue(
      bundle.appealPolicies.find((p) => p.policyId === decision.proposal.appealPolicyId)?.automaticStay === 'NONE',
      'AUTOMATIC_STAY_REVIEW_REQUIRED',
    );
    const now = new Date(this.clock()).toISOString();
    if (cmd.payload.receipt?.officeCopyInspection)
      verifyOfficeCopyInspection(this.db, this.blobs, w, actor, decision, cmd.payload.receipt, now);
    if (decision.proposal.effects[0].kind === 'SET_STAY') {
      const outbox = this.#row(w, 'decision-outbox', rid);
      const { source, original, sourceStatus, sourceOutbox, orders } = this.#paperStaySource(
        w,
        actor,
        current,
        decision.proposal,
        Boolean(outbox.value.stayReceiptId),
      );
      return reconcilePaperStay({
        cmd,
        actor,
        decision,
        current,
        sourceStatus,
        orders,
        status: get('decision-status', rid),
        outbox: outbox.value,
        get,
        recordActor: () => this.#recordCommand(w, caseId, actor, cmd.commandId, bytes),
        verifyEvidence: (ref) => this.blobs.content(w, actor.principalId, ref.digest, current.scope),
        save: (kind, id, rev, value) =>
          this.#save(w, caseId, kind, id, rev === 'next' ? BigInt(outbox.version) + 1n : rev, value, actor),
        changeSource: (active, next) => {
          this.#save(
            w,
            source.caseId,
            'decision-outbox',
            original.decisionId,
            BigInt(sourceOutbox.version) + 1n,
            { ...sourceOutbox.value, paperStayOrders: active },
            actor,
          );
          this.#save(
            w,
            source.caseId,
            'decision-status',
            original.decisionId,
            next,
            { ...sourceStatus, statusRevision: next, stayedEffectIds: stayedEffects(active) },
            actor,
          );
        },
      });
    }
    if (decision.proposal.effects[0].kind === 'AUTHORIZE_RECONSIDERATION') {
      const { source, original, previousStatus } = this.#reconsiderationSource(w, actor, current, decision.proposal, {
        applied: true,
      });
      requireValue(!this.#unresolved(w, source.caseId, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
      const outbox = this.#row(w, 'decision-outbox', rid);
      return applyReconsideration({
        cmd,
        actor,
        decision,
        current,
        source,
        original,
        status: get('decision-status', rid),
        outbox: outbox.value,
        get,
        save: (kind, id, rev, value) =>
          this.#save(w, caseId, kind, id, rev === 'next' ? BigInt(outbox.version) + 1n : rev, value, actor),
        recordActor: () => this.#recordCommand(w, caseId, actor, cmd.commandId, bytes),
        verifyEvidence: (ref) => this.blobs.content(w, actor.principalId, ref.digest, current.scope),
        reopen: (basis) => {
          const rev = BigInt(previousStatus.statusRevision) + 1n;
          this.#save(
            w,
            source.caseId,
            'decision-status',
            original.decisionId,
            rev,
            { ...previousStatus, statusRevision: String(rev), reviewStatus: 'REVIEW_REQUIRED' },
            actor,
          );
          this.#change(
            w,
            source,
            { lifecycle: 'ROUTED', closureRecord: undefined, reconsideration: basis },
            { authorizationDecisionId: rid, receiptId: cmd.commandId, basis },
          );
        },
      });
    }
    return applyDecisionEffects({
      exhibitionClocks: this.exhibitionClocks,
      venueResults: this.venueResults,
      db: this.db,
      cmd,
      actor,
      decision,
      current,
      policy,
      status: get('decision-status', rid),
      outbox: get('decision-outbox', rid),
      ownerNodeId: this.ownerNodeId,
      ownerEpoch: this.ownerEpoch,
      get,
      now,
      save: (kind, id, version, body) => this.#save(w, caseId, kind, id, version, body, actor),
      change: (event, patch = {}) => this.#change(w, current, patch, event),
      verifyEvidence: (ref) => this.blobs.content(w, actor.principalId, ref.digest, decision.proposal.scope),
      recordActor: () =>
        this.db
          .prepare('INSERT INTO procedure_commands VALUES (?,?,?,?,?,?,?)')
          .run(w, caseId, cmd.commandId, actor.personId, actor.principalId, now, bytes),
    });
  }
  #linkCases(w, actor, cmd, bytes) {
    const { caseIds, relation } = cmd.payload;
    requireValue(distinct(caseIds) && caseIds.includes(cmd.targetId), 'INVALID_CASE_LINK', 422);
    const cases = caseIds.map((id) => {
      const { current } = this.#context(w, actor, id, 'LinkCases');
      requireValue(!this.#unresolved(w, id, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
      return current;
    });
    if (relation === 'APPEAL_OF') {
      const appeal = cases.find((c) => c.caseId === cmd.targetId);
      const underlying = cases.find((c) => c.caseId !== cmd.targetId);
      requireValue(
        cases.length === 2 &&
          appeal.caseKind === 'APPEAL' &&
          appeal.appealedDecisionId &&
          this.#row(w, 'decisions', appeal.appealedDecisionId).caseId === underlying.caseId,
        'APPEAL_LINK_MISMATCH',
      );
    }
    this.#recordCommand(w, cmd.targetId, actor, cmd.commandId, bytes);
    for (const current of cases) {
      const relatedCaseIds = [...new Set([...current.relatedCaseIds, ...caseIds])]
        .filter((id) => id !== current.caseId)
        .sort();
      requireValue(relatedCaseIds.length <= 1000, 'CASE_LINK_LIMIT');
      if (sameIds(current.relatedCaseIds, relatedCaseIds)) continue;
      // A later filing may refer to a closed case. The association preserves its closure and custody record.
      if (current.decisionHeadId) {
        requireValue(
          this.#row(w, 'decision-status', current.decisionHeadId).value.effectStatus === 'APPLIED',
          'APPLICATION_PENDING',
        );
      }
      this.#change(w, current, { relatedCaseIds }, { ...cmd.payload, commandId: cmd.commandId });
    }
    return resourceRef('cases', cmd.targetId);
  }
  #recordCommand(w, id, actor, commandId, bytes) {
    this.db
      .prepare('INSERT INTO procedure_commands VALUES (?,?,?,?,?,?,?)')
      .run(w, id, commandId, actor.personId, actor.principalId, new Date(this.clock()).toISOString(), bytes);
  }
  #verifyTranslationSources(w, owner, current, entries, material) {
    const originals = new Set(material.flatMap((item) => (item.translation ? [item.translation.originalDigest] : [])));
    if (!originals.size) return;
    const receipt = this.db
      .prepare('SELECT record,receipt_digest FROM case_receipts WHERE workspace=? AND case_id=?')
      .get(w, current.caseId);
    originals.delete(receipt.receipt_digest);
    originals.delete(digest(JSON.parse(receipt.record)));
    for (const entry of entries)
      originals.delete('sha256:' + createHash('sha256').update(entry.record_bytes).digest('hex'));
    for (const original of originals) {
      try {
        this.blobs.content(w, owner, original, current.scope);
      } catch (error) {
        if (error.code === 'NOT_FOUND') throw new ApiError(409, 'TRANSLATION_ORIGINAL_UNAVAILABLE');
        throw error;
      }
    }
  }
  #command(w, actor, cmd, bytes) {
    validateRecord(cmd.operation + 'Command', cmd);
    requireValue(w === cmd.workspaceId, 'NOT_FOUND', 404);
    const { operation: op, payload: x, commandId } = cmd;
    if (op === 'ConfirmAdvancement') {
      requireValue(cmd.targetId === x.advancementId, 'COMMAND_TARGET_MISMATCH', 422);
      const { caseId, value: decision } = this.#row(w, 'decisions', x.authorityDecisionId);
      const { current, policy } = this.#context(w, actor, caseId, op, decision.proposal.procedurePolicyId);
      requireValue(current.decisionHeadId === decision.decisionId, 'DECISION_NOT_CURRENT');
      requireValue(!this.#unresolved(w, caseId, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
      requireValue(policy.selectionWithdrawalRule, 'ADVANCEMENT_APPROVAL_REQUIRED');
      const mandates = this.#assignments(w, current.scope).filter(
        (a) =>
          a?.personId === actor.personId &&
          this.#active(a, current.scope) &&
          policy.authorityRoles.includes(a.role) &&
          a.eligibleFunctions.includes(op),
      );
      requireValue(mandates.length === 1, 'SELECTION_APPOINTMENT_REQUIRED', 403);
      const ruling = this.#row(w, 'selection-withdrawals', decision.decisionId).value;
      const { record, previousCaseId } = filedAdvancement(
        this.db,
        actor,
        decision,
        ruling,
        x,
        mandates[0],
        new Date(this.clock()).toISOString(),
      );
      if (previousCaseId && previousCaseId !== caseId) this.#context(w, actor, previousCaseId, op, undefined, true);
      this.#recordCommand(w, caseId, actor, commandId, bytes);
      return this.#save(w, caseId, 'advancements', x.advancementId, record.revision, record, actor, previousCaseId);
    }
    if (op === 'RecordDecisionApplication' || op === 'ConfirmDecisionApplication')
      return this.#applyDecision(w, actor, cmd, bytes);
    if (op === 'RecordDecisionNotice') return this.#notice(w, actor, cmd, bytes);
    if (op === 'LinkCases') return this.#linkCases(w, actor, cmd, bytes);
    let id = x.caseId ?? x.snapshot?.caseId ?? x.proposal?.caseId;
    let deliberation;
    if (!id) {
      if (op === 'ResolveConflictDeclaration') id = this.#row(w, 'conflicts', x.declarationId).caseId;
      else if (op === 'IssueDecision') id = this.#row(w, 'decision-proposals', x.proposalId).caseId;
      else if (op === 'ReplacePanelMember') id = this.#row(w, 'panels', x.panelId).caseId;
      else {
        const packet = x.ballot ?? x.castingVote;
        if (packet) {
          const pd = packet.decisionProposalDigest ?? packet.proposalDigest;
          const row = this.db
            .prepare(
              "SELECT id,case_id FROM procedure_records WHERE workspace=? AND kind='decision-proposals' AND json_extract(record,'$.proposalDigest')=?",
            )
            .get(w, pd);
          requireValue(row, 'NOT_FOUND', 404);
          deliberation = this.#row(w, 'deliberations', row.id).value;
        } else deliberation = this.#row(w, 'deliberations', x.proposalId).value;
        id = deliberation.caseId;
      }
    }
    requireValue(
      [
        id,
        x.panelId,
        x.proposalId,
        x.proposedDecisionId,
        x.externalRecordId,
        x.declarationId,
        x.snapshot?.panelId,
        x.proposal?.proposalId,
        x.ballot?.panelId,
        x.castingVote?.panelId,
      ].includes(cmd.targetId),
      'COMMAND_TARGET_MISMATCH',
      422,
    );
    const ctx = this.#context(w, actor, id, op, x.policyId);
    const { current, policy, manifest, bundle } = ctx;
    this.#recordCommand(w, id, actor, commandId, bytes);
    if (op !== 'RecordConflictDeclaration')
      requireValue(!this.#unresolved(w, id, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
    requireValue(current.lifecycle !== 'CLOSED', 'CASE_CLOSED');
    const save = (kind, rid, rev, body) => this.#save(w, id, kind, rid, rev, body, actor);
    const get = (kind, rid) => {
      const row = this.#row(w, kind, rid);
      requireValue(row.caseId === id, 'NOT_FOUND', 404);
      return row.value;
    };
    if (op === 'ReferToExternalAuthority' || op === 'CloseProcedureCase') {
      const patch = recordCaseDisposition({
        venueResults: this.venueResults,
        cmd,
        current,
        policy,
        bundle,
        get,
        personId: actor.personId,
        now: new Date(this.clock()).toISOString(),
        verify: (ref) => this.blobs.content(w, actor.principalId, ref.digest, current.scope),
        hasOpenAppeal: (rid) => this.#hasOpenAppeal(w, actor.meetId, rid),
      });
      this.#change(w, current, patch, { commandId, ...patch });
      return resourceRef('cases', id);
    }
    requireValue(current.lifecycle !== 'REFERRED', 'CASE_REFERRED');
    const handoff =
      op === 'RouteCase' &&
      ctx.appealMerits &&
      current.lifecycle === 'DECIDED' &&
      current.decisionHeadId === ctx.admissionId &&
      !current.appealAdmissionDecisionId;
    requireValue(handoff || this.#meritsReady(w, current), 'CASE_ALREADY_DECIDED');
    if (current.reconsideration)
      requireValue(!['RouteCase', 'VerifyExternalDecision'].includes(op), 'RECONSIDERATION_ROUTE_PINNED');
    if (op === 'RouteCase') {
      requireValue(current.caseRevision === x.expectedCaseRevision, 'CASE_REVISION_MISMATCH');
      requireValue(!x.policyPin || isDeepStrictEqual(x.policyPin, routingPin(manifest, policy)), 'ROUTING_STALE');
      requireValue(x.routeReason.trim(), 'ROUTE_REASON_REQUIRED', 422);
      if (ctx.appeal)
        requireValue(
          (handoff ? x.admissibility === 'ADMISSIBLE' : !ctx.appealMerits && x.admissibility === 'UNDECIDED') &&
            x.bodyId === null &&
            x.routeReason.trim(),
          'APPEAL_ADMISSIBILITY_REVIEW_REQUIRED',
        );
      if (policy.method === 'EXTERNAL_RECORD_ONLY') {
        requireValue(x.admissibility === 'UNDECIDED' && x.bodyId === null, 'EXTERNAL_JURISDICTION_ONLY');
        if (current.lifecycle !== 'OPEN')
          requireValue(this.#route(w, id).policyId === policy.policyId, 'JURISDICTION_REVIEW_REQUIRED');
      }
      const last =
        this.db
          .prepare(
            "SELECT CAST(MAX(version) AS TEXT) AS version FROM procedure_records WHERE workspace=? AND kind='routing' AND id=?",
          )
          .get(w, id).version ?? 0;
      const routing = {
        ...x,
        ...(ctx.appeal && { appealReview: ctx.appeal.review }),
        policyRevision: policy.policyRevision,
        manifestDigest: digest(manifest),
        issuedBy: actor.personId,
      };
      save('routing', id, BigInt(last) + 1n, routing);
      this.#change(
        w,
        current,
        {
          lifecycle: 'ROUTED',
          admissibility: x.admissibility,
          ...(handoff && { decisionHeadId: null, appealAdmissionDecisionId: ctx.admissionId }),
        },
        routing,
      );
      return resourceRef('cases', id);
    }
    if (op === 'RecordConflictDeclaration' || op === 'ResolveConflictDeclaration') {
      for (const ref of x.evidenceRefs) this.blobs.content(w, actor.principalId, ref.digest, current.scope);
      if (op === 'RecordConflictDeclaration') {
        const appointment = this.#assignments(w, current.scope, x.appointmentId)[0];
        requireValue(appointment && containsScope(appointment.scope, current.scope), 'APPOINTMENT_MISSING');
        requireValue(
          appointment.personId === actor.personId ||
            this.#assignments(w, current.scope).some(
              (a) =>
                a.role === 'CLERK' &&
                a.personId === actor.personId &&
                this.#active(a, current.scope) &&
                a.eligibleFunctions.includes(op),
            ),
          'DECLARATION_MANDATE_REQUIRED',
          403,
        );
        save('conflicts', commandId, 1, { ...x, personId: appointment.personId, generation: appointment.generation });
      } else {
        const declaration = get('conflicts', x.declarationId);
        requireValue(
          declaration.personId !== actor.personId && x.authorityPolicyId === policy.policyId && x.evidenceRefs.length,
          'CONFLICT_RESOLUTION_DENIED',
        );
        save('conflict-resolutions', x.declarationId, 1, x);
      }
      this.#change(w, current, {}, { commandId, op, ...x });
      return resourceRef('cases', id);
    }
    requireValue(hearingEligible(ctx), 'CASE_NOT_ADMITTED');
    if (op === 'FreezeCaseRecord') {
      requireValue(
        x.expectedCaseRevision === current.caseRevision && isDeepStrictEqual(x.scope, current.scope),
        'CASE_REVISION_MISMATCH',
      );
      const entries = this.db
        .prepare('SELECT entry_id,operation,record_bytes FROM case_entries WHERE workspace=? AND case_id=?')
        .all(w, id);
      requireValue(
        sameIds(
          x.evidenceIds,
          entries.filter((e) => e.operation === 'RecordExternalDecisionEvidence').map((e) => e.entry_id),
        ) &&
          sameIds(
            x.partySubmissionIds,
            entries.filter((e) => e.operation === 'RecordPartySubmission').map((e) => e.entry_id),
          ),
        'EVIDENCE_LIST_INCOMPLETE',
      );
      const material = [current, ...entries.map((e) => JSON.parse(Buffer.from(e.record_bytes)))];
      this.#verifyTranslationSources(w, ctx.owner, current, entries, material);
      for (const item of material) {
        const refs = [
          ...(item.evidenceRefs ?? []),
          ...[item.received, item.claimedDecisionTime, item.incidentTime, item.reportedTime].flatMap(
            (v) => v?.evidenceRefs ?? [],
          ),
        ];
        for (const ref of refs) this.blobs.content(w, ctx.owner, ref.digest, current.scope);
        if (item.documentDigest) this.blobs.content(w, ctx.owner, item.documentDigest, current.scope);
      }
      const cut = {
        cutId: commandId,
        caseId: id,
        caseRevision: current.caseRevision,
        caseDigest: current.caseDigest,
        evidenceIds: [...x.evidenceIds].sort(),
        partySubmissionIds: [...x.partySubmissionIds].sort(),
        consultationIds: this.db
          .prepare(
            "SELECT id FROM procedure_records WHERE workspace=? AND case_id=? AND kind='consultations' ORDER BY id",
          )
          .all(w, id)
          .map((r) => r.id),
      };
      return save('evidence-cuts', commandId, 1, { ...cut, cutDigest: digest(cut) });
    }
    if (op === 'ConstitutePanel' || op === 'ReplacePanelMember') {
      const existing = op === 'ReplacePanelMember' ? get('panels', x.panelId) : null;
      let p = x.snapshot;
      if (existing) {
        requireValue(
          existing.panelRevision === x.expectedPanelRevision &&
            existing.memberAppointmentIds.includes(x.oldAppointmentId) &&
            !existing.memberAppointmentIds.includes(x.newAppointmentId),
          'PANEL_REVISION_STALE',
        );
        const oldPin = existing.appointmentGenerations.find((pin) => pin.appointmentId === x.oldAppointmentId);
        requireValue(oldPin, 'APPOINTMENT_GENERATION_STALE');
        const oldMember = this.#assignments(w, current.scope, x.oldAppointmentId, BigInt(oldPin.generation))[0];
        requireValue(oldMember, 'APPOINTMENT_MISSING');
        const oldPerson = oldMember.personId;
        const newMember = this.#assignments(w, current.scope, x.newAppointmentId)[0];
        requireValue(newMember, 'APPOINTMENT_MISSING');
        p = {
          ...existing,
          panelRevision: String(BigInt(existing.panelRevision) + 1n),
          memberAppointmentIds: existing.memberAppointmentIds.map((a) =>
            a === x.oldAppointmentId ? x.newAppointmentId : a,
          ),
          appointmentGenerations: existing.appointmentGenerations.map((v) =>
            v.appointmentId === x.oldAppointmentId
              ? { appointmentId: x.newAppointmentId, generation: newMember.generation }
              : v,
          ),
          presentPersonIds: existing.presentPersonIds.filter((a) => a !== oldPerson),
          recusedPersonIds: existing.recusedPersonIds.filter((a) => a !== oldPerson),
          conflictReviewedPersonIds: existing.conflictReviewedPersonIds.filter((person) => person !== oldPerson),
          chairPersonId: existing.chairPersonId === oldPerson ? null : existing.chairPersonId,
        };
        p.panelDigest = hashRecord(p, 'panelDigest');
      }
      requireValue(!ctx.route.bodyId || p.panelId === ctx.route.bodyId, 'ROUTED_BODY_MISMATCH');
      const evidence = x.constitutionEvidence ?? x.evidenceRefs;
      requireValue(evidence.length, 'PANEL_EVIDENCE_REQUIRED');
      for (const ref of evidence) this.blobs.content(w, actor.principalId, ref.digest, current.scope);
      const cut = this.db
        .prepare(
          "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='evidence-cuts' AND json_extract(record,'$.cutDigest')=?",
        )
        .get(w, id, p.evidenceCutDigest);
      // A replacement records a membership change against the prior panel. Confirming
      // attendance and resuming the hearing require a cut of the current case revision.
      requireValue(
        cut &&
          (op === 'ReplacePanelMember' || JSON.parse(cut.record).caseRevision === current.caseRevision) &&
          p.procedurePolicyId === policy.policyId &&
          p.policyRevision === policy.policyRevision &&
          p.panelDigest === hashRecord(p, 'panelDigest'),
        'PANEL_CUT_INVALID',
      );
      this.#members(w, current.scope, policy, p, op === 'ConstitutePanel');
      return save('panels', p.panelId, p.panelRevision, p);
    }
    if (op === 'DraftDecision' || op === 'VerifyExternalDecision') {
      const p = x.proposal,
        cut = get('evidence-cuts', p.evidenceCutId);
      const external =
        op === 'VerifyExternalDecision'
          ? externalDecisionAuthority(this.db, this.blobs, w, actor, cmd, ctx, cut, this.clock())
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
        const supported = checkFiledTimeRelief(this.db, this.blobs, w, ctx.owner, current, cut, effect, papers);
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
      checkCaseWithdrawal(this.db, w, current, p, policy, cut, external?.audit.review.decisionFrom);
      if (policy.partyHearingRule)
        checkPartyHearing(
          this.db,
          w,
          current,
          p,
          policy,
          cut,
          external?.audit.review.decisionFrom ?? new Date(this.clock()).toISOString(),
        );
      const stay = p.effects[0].kind === 'SET_STAY' && !external && this.#paperStaySource(w, actor, current, p);
      const permit =
        p.effects[0].kind === 'AUTHORIZE_RECONSIDERATION' &&
        !external &&
        this.#reconsiderationSource(w, actor, current, p);
      if (current.caseKind === 'RECONSIDERATION') requireValue(permit, 'RECONSIDERATION_TARGET_MISMATCH');
      if (current.reconsideration) {
        const previous = this.#row(w, 'decisions', current.reconsideration.previousDecisionId).value;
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
        p.effects[0].kind === 'SET_ENTRY_STATUS' && !ctx.appeal && !external && this.venueResults?.decisionInputs(p);
      const runChanges = external ? null : scheduledChanges(p);
      if (runChanges?.[0].payload.action === 'POSTPONE')
        requireValue(!!ctx.policy.officePostponementRule, 'OFFICE_POSTPONEMENT_RULE_REQUIRED');
      if (runChanges) this.scheduledRuns.checkOrder(p, current, manifest, runChanges);
      const localCase =
        p.affectedTargets.length === 1 &&
        p.affectedTargets.every(
          (t) =>
            t.targetId === id &&
            t.targetKind === 'PROCEDURE' &&
            t.ownerNodeId === this.ownerNodeId &&
            t.ownerEpoch === this.ownerEpoch &&
            t.expectedRevision === current.caseRevision,
        );
      requireValue(
        this.ownerNodeId &&
          this.ownerEpoch &&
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
      if (filedRelief && !external && this.exhibitionClocks?.owns(p))
        save('exhibition-clock-papers', p.proposalId, 1, clockPapers);
      if (entryInputs) save('entry-decision-inputs', p.proposalId, 1, entryInputs);
      this.#checkCaseEffect(w, ctx, p);
      if (ctx.policy.selectionWithdrawalRule || p.effects.some((e) => e.payload.selectionWithdrawal)) {
        requireValue(!external, 'SELECTION_WITHDRAWAL_RULE_REQUIRED');
        checkSelectionWithdrawal(this.db, this.blobs, w, p, ctx.policy, bundle, new Date(this.clock()).toISOString());
      }
      if (ctx.policy.entryCategoryRule || p.effects.some((e) => e.payload.entryCategoryCorrection)) {
        requireValue(!external, 'ENTRY_CATEGORY_AUTHORITY_REQUIRED');
        readEntryCategoryCorrection(this.db, this.blobs, w, p, ctx.policy);
      }
      if (external && ctx.policy.officePostponementRule) throw new ApiError(409, 'OFFICE_POSTPONEMENT_RULE_REQUIRED');
      if (external && ctx.policy.officeTimetableRule) throw new ApiError(409, 'OFFICE_TIMETABLE_RULE_REQUIRED');
      checkOfficeRosterRuling(this.db, this.blobs, actor, current, p, ctx.policy, bundle, external);
      checkOfficeHallBookings(this.blobs, actor, current, p, ctx.policy, external);
      checkOfficeTimetableReview(this.db, this.blobs, actor, current, p, policy, external);
      checkOfficeCopyDelivery(p, policy, manifest, this.clock(), this.db, w, current);
      requireValue(hasDecisionBasis(p), 'DECISION_BASIS_REQUIRED');
      for (const effect of p.effects) {
        if (effect.kind !== 'MANUAL_OUTCOME_ONLY') continue;
        requireValue(
          effect.payload.description.trim() && effect.payload.evidenceRefs.length,
          'MANUAL_OUTCOME_EVIDENCE_REQUIRED',
          422,
        );
        for (const ref of effect.payload.evidenceRefs)
          this.blobs.content(w, actor.principalId, ref.digest, current.scope);
      }
      if (external) {
        const existing = this.db
          .prepare(
            "SELECT case_id,record FROM procedure_records WHERE workspace=? AND kind='decision-proposals' AND id=?",
          )
          .get(w, p.proposalId);
        if (existing)
          requireValue(existing.case_id === id && isDeepStrictEqual(JSON.parse(existing.record), p), 'PROPOSAL_STALE');
        else save('decision-proposals', p.proposalId, 1, p);
        save('external-verifications', commandId, 1, external.audit);
        return this.#publishDecision(
          w,
          current,
          policy,
          bundle,
          { ...external.decision, ...(ctx.appeal && { appealReview: appealInformation(ctx.appeal) }) },
          save,
        );
      }
      return save('decision-proposals', p.proposalId, 1, p);
    }
    if (op === 'RecordConsultation') {
      const proposal = get('decision-proposals', x.proposalId);
      const app = this.#assignments(w, current.scope, x.consultedAppointmentId)[0];
      requireValue(
        proposal.expectedCaseRevision === current.caseRevision &&
          x.evidenceCutDigest === proposal.evidenceCutDigest &&
          proposal.proposalDigest === x.proposalDigest &&
          proposal.ruleManifestDigest === digest(manifest),
        'CONSULTATION_CUT_STALE',
      );
      requireValue(
        this.#active(app, current.scope) &&
          app.generation === x.appointmentGeneration &&
          app.personId === actor.personId &&
          app.eligibleFunctions.includes(op) &&
          policy.requiredConsultationRoles.includes(app.role),
        'CONSULTATION_MANDATE_REQUIRED',
        403,
      );
      for (const ref of [...x.evidenceRefs, ...x.received.evidenceRefs])
        this.blobs.content(w, actor.principalId, ref.digest, current.scope);
      const facts = { ...x, consultedPersonId: app.personId, consultedRole: app.role };
      const prior = this.db
        .prepare(
          "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='consultations' AND json_extract(record,'$.proposalId')=?",
        )
        .all(w, id, x.proposalId);
      for (const row of prior) {
        const { consultationId, ...original } = JSON.parse(row.record);
        if (isDeepStrictEqual(original, facts)) return resourceRef('consultations', consultationId);
      }
      const ref = save('consultations', commandId, 1, { consultationId: commandId, ...facts });
      const voting = this.db
        .prepare(
          "SELECT record FROM procedure_records WHERE workspace=? AND kind='deliberations' AND id=? ORDER BY version DESC LIMIT 1",
        )
        .get(w, x.proposalId);
      const meeting = voting && JSON.parse(voting.record);
      if (meeting && (meeting.closedCutId || meeting.ballotRevision !== '0'))
        this.#change(w, current, {}, { consultationId: commandId, proposalId: x.proposalId });
      return ref;
    }
    if (policy.method === 'INDIVIDUAL' && (op === 'IssueDecision' || op === 'OpenDeliberation')) {
      const proposal = get('decision-proposals', x.proposalId);
      requireValue(hasDecisionBasis(proposal), 'DECISION_BASIS_REQUIRED');
      const cut = get('evidence-cuts', proposal.evidenceCutId);
      requireValue(
        proposal.expectedCaseRevision === current.caseRevision &&
          proposal.factsDigest === current.caseDigest &&
          proposal.procedurePolicyId === policy.policyId &&
          proposal.ruleManifestDigest === digest(manifest) &&
          proposal.evidenceCutDigest === cut.cutDigest,
        'PROPOSAL_STALE',
      );
      if (op === 'OpenDeliberation') {
        requireValue(
          x.panelId === null && x.authorityPolicyId === policy.policyId && x.evidenceCutDigest === cut.cutDigest,
          'INDIVIDUAL_MANDATE_REQUIRED',
        );
        return resourceRef('decision-proposals', proposal.proposalId);
      }
      const auth = x.authority;
      const app = this.#individualMandates(w, actor, ctx).find((a) => a.appointmentId === auth.appointmentIds[0]);
      requireValue(
        auth.appointmentIds.length === 1 && app && app.generation === auth.individualAppointmentGeneration,
        'INDIVIDUAL_MANDATE_REQUIRED',
        403,
      );
      requireValue(
        auth.policyId === policy.policyId &&
          auth.policyRevision === policy.policyRevision &&
          auth.panelSnapshotId === null &&
          auth.ballotIds.length === 0 &&
          auth.castingVoteId === null &&
          auth.ballotCutId == null &&
          auth.ballotCutDigest == null &&
          auth.externalVerificationId === null &&
          sameIds(
            auth.consultationIds,
            this.#advice(w, ctx, proposal).map((row) => row.id),
          ),
        'AUTHORITY_CUT_INVALID',
      );
      return this.#issue(w, actor, cmd, ctx, proposal, [app.personId], save);
    }
    if (op === 'OpenDeliberation') {
      requireValue(x.panelId && x.authorityPolicyId === policy.policyId, 'PANEL_REQUIRED');
      const p = get('decision-proposals', x.proposalId),
        panel = get('panels', x.panelId);
      const record = {
        proposalId: p.proposalId,
        caseId: id,
        panelId: panel.panelId,
        panelRevision: panel.panelRevision,
        proposalDigest: p.proposalDigest,
        evidenceCutDigest: x.evidenceCutDigest,
        ballotRevision: '0',
        closedCutId: null,
      };
      requireValue(panel.evidenceCutDigest === x.evidenceCutDigest, 'EVIDENCE_CUT_STALE');
      this.#panelFor(w, ctx, record);
      return save('deliberations', p.proposalId, 0, record);
    }
    if (op === 'IssueDecision') deliberation = get('deliberations', x.proposalId);
    const { panel, proposal, present, eligible, advice } = this.#votingContext(w, ctx, deliberation);
    const active = present.find((a) => a.personId === actor.personId);
    if (op === 'RecordBallot' || op === 'RecordCastingVote')
      requireValue(active?.eligibleFunctions.includes(op), 'NOT_PRESENT_ELIGIBLE', 403);
    const b = x.ballot ?? x.castingVote ?? x;
    if (op !== 'IssueDecision')
      requireValue(
        b.panelId === panel.panelId &&
          b.panelRevision === panel.panelRevision &&
          (b.proposalDigest ?? b.decisionProposalDigest) === proposal.proposalDigest &&
          b.evidenceCutDigest === panel.evidenceCutDigest,
        'BALLOT_CUT_STALE',
      );
    const votes = this.#votes(w, deliberation);
    if (op === 'RecordBallot') {
      requireValue(!deliberation.closedCutId, 'VOTING_CLOSED');
      const previous = votes.get(actor.personId);
      requireValue(
        (previous?.ballotId ?? null) === b.replacesBallotId &&
          (!previous || policy.ballotReplacement === 'BEFORE_CLOSE'),
        'BALLOT_REPLACEMENT_DENIED',
      );
      requireValue(b.choice !== 'ABSTAIN' || policy.abstentionHandling !== 'NOT_PERMITTED', 'ABSTENTION_DENIED');
      save('ballots', b.ballotId, 1, {
        ...b,
        proposalDigest: proposal.proposalDigest,
        personId: actor.personId,
        appointmentId: active.appointmentId,
        appointmentGeneration: active.generation,
      });
      const next = String(BigInt(deliberation.ballotRevision) + 1n);
      return save('deliberations', proposal.proposalId, next, { ...deliberation, ballotRevision: next });
    }
    if (op === 'CloseBallot') {
      requireValue(
        !deliberation.closedCutId && x.expectedBallotRevision === deliberation.ballotRevision,
        'BALLOT_REVISION_STALE',
      );
      const outstanding = present
        .map((a) => a.personId)
        .filter((person) => !votes.has(person))
        .sort();
      if (outstanding.length) {
        requireValue(
          policy.outstandingBallots === 'ALLOW_DOCUMENTED_CLOSE' && x.outstandingReason,
          'BALLOTS_OUTSTANDING',
        );
      } else requireValue(x.outstandingReason === undefined, 'NO_OUTSTANDING_BALLOTS');
      const records = [...votes.values()]
        .sort((a, b) => (a.personId < b.personId ? -1 : 1))
        .map(({ ballotId, personId, appointmentId, appointmentGeneration, choice }) => ({
          ballotId,
          personId,
          appointmentId,
          appointmentGeneration,
          choice,
        }));
      const cut = {
        cutId: commandId,
        caseId: id,
        proposalId: proposal.proposalId,
        panelId: panel.panelId,
        panelRevision: panel.panelRevision,
        proposalDigest: proposal.proposalDigest,
        evidenceCutDigest: panel.evidenceCutDigest,
        ballotRevision: deliberation.ballotRevision,
        ballots: records,
        outstandingPersonIds: outstanding,
        outstandingReason: x.outstandingReason ?? null,
        closedAt: new Date(this.clock()).toISOString(),
        closedByPersonId: actor.personId,
      };
      const ref = save('ballot-cuts', commandId, 1, { ...cut, cutDigest: digest(cut) });
      save('deliberations', proposal.proposalId, BigInt(deliberation.ballotRevision) + 1n, {
        ...deliberation,
        closedCutId: commandId,
      });
      return ref;
    }
    requireValue(deliberation.closedCutId, 'BALLOT_NOT_CLOSED');
    const cut = get('ballot-cuts', deliberation.closedCutId);
    const yes = cut.ballots.filter((v) => v.choice === 'YES').length,
      no = cut.ballots.filter((v) => v.choice === 'NO').length;
    const abstain = cut.ballots.length - yes - no;
    const signed = cut.ballots.every((v) =>
      present.some(
        (a) =>
          a.personId === v.personId && a.appointmentId === v.appointmentId && a.generation === v.appointmentGeneration,
      ),
    );
    requireValue(
      signed && cut.proposalDigest === proposal.proposalDigest && cut.evidenceCutDigest === panel.evidenceCutDigest,
      'BALLOT_CUT_STALE',
    );
    if (op === 'RecordCastingVote') {
      requireValue(
        b.ballotCutId === cut.cutId &&
          b.ballotCutDigest === cut.cutDigest &&
          policy.tiePolicy === 'RULE_AUTHORIZED_CHAIR_VOTE' &&
          policy.approvalMethod === 'STRICT_MAJORITY' &&
          cut.outstandingPersonIds.length === 0 &&
          yes > 0 &&
          yes === no &&
          panel.chairPersonId === actor.personId &&
          policy.ruleRefs.some((ref) => isDeepStrictEqual(ref, b.ruleBasis)),
        'CASTING_VOTE_DENIED',
      );
      save('casting-votes', cut.cutId, 1, b);
      return resourceRef('ballot-cuts', cut.cutId);
    }
    requireValue(op === 'IssueDecision', 'CAPABILITY_UNAVAILABLE', 503);
    const auth = x.authority;
    requireValue(
      auth.individualAppointmentGeneration === undefined &&
        auth.ballotCutId === cut.cutId &&
        auth.ballotCutDigest === cut.cutDigest &&
        auth.panelSnapshotId === panel.panelId &&
        sameIds(
          auth.ballotIds,
          cut.ballots.map((v) => v.ballotId),
        ) &&
        sameIds(auth.appointmentIds, panel.memberAppointmentIds) &&
        auth.policyId === policy.policyId &&
        auth.policyRevision === policy.policyRevision &&
        !auth.externalVerificationId &&
        sameIds(
          auth.consultationIds,
          advice.map((row) => row.id),
        ),
      'AUTHORITY_CUT_INVALID',
    );
    const base =
      policy.majorityBasis === 'ELIGIBLE_MEMBERS'
        ? eligible.length
        : policy.majorityBasis === 'PRESENT_ELIGIBLE'
          ? present.length
          : cut.ballots.length;
    const denom = base - (policy.abstentionHandling === 'EXCLUDE_IF_RULE_PERMITS' ? abstain : 0);
    let approved =
      denom > 0 &&
      (policy.approvalMethod === 'UNANIMOUS'
        ? yes > 0 && yes === eligible.length
        : policy.approvalMethod === 'STRICT_MAJORITY' && yes * 2 > denom);
    const casting = this.db
      .prepare("SELECT record FROM procedure_records WHERE workspace=? AND kind='casting-votes' AND id=?")
      .get(w, cut.cutId);
    const tiedVote = casting ? JSON.parse(casting.record) : null;
    requireValue((tiedVote?.castingVoteId ?? null) === auth.castingVoteId, 'CASTING_VOTE_MISMATCH');
    if (tiedVote) approved = tiedVote.choice === 'YES';
    requireValue(approved, 'DECISION_NOT_APPROVED');
    return this.#issue(
      w,
      actor,
      cmd,
      ctx,
      proposal,
      cut.ballots.map((v) => v.personId),
      save,
    );
  }
  #issue(w, actor, cmd, ctx, proposal, decidedByPersonIds, save) {
    checkRosterIssue(this.db, w, proposal);
    const { commandId, payload: x } = cmd;
    const { current, policy, bundle } = ctx;
    this.#checkCaseEffect(w, ctx, proposal);
    requireValue(
      x.proposalDigest === proposal.proposalDigest &&
        x.expectedCaseRevision === current.caseRevision &&
        x.expectedDecisionHeadId === current.decisionHeadId &&
        this.#currentTargets(w, proposal, current, actor, ctx.manifest),
      'CASE_REVISION_MISMATCH',
    );
    const when = new Date(this.clock()).toISOString();
    if (proposal.effects.some((effect) => effect.payload.acceptedWithdrawal))
      checkCaseWithdrawal(
        this.db,
        w,
        current,
        proposal,
        policy,
        this.#row(w, 'evidence-cuts', proposal.evidenceCutId).value,
      );
    if (policy.partyHearingRule)
      checkPartyHearing(
        this.db,
        w,
        current,
        proposal,
        policy,
        this.#row(w, 'evidence-cuts', proposal.evidenceCutId).value,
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
    if (ctx.appealMerits) reserveRehearing(this.db, w, ctx, decision, save);
    return this.#publishDecision(w, current, policy, bundle, decision, save);
  }
  #publishDecision(w, current, policy, bundle, decision, save) {
    const { decisionId, proposal } = decision;
    if (proposal.effects[0].payload.selectionWithdrawal) {
      const checked = checkSelectionWithdrawal(
        this.db,
        this.blobs,
        w,
        proposal,
        policy,
        bundle,
        new Date(this.clock()).toISOString(),
      );
      save('selection-withdrawals', decisionId, 1, { ...checked.record, decisionId, caseId: current.caseId });
    }
    checkPublicExtract(proposal, policy, decision.recordOrigin === 'NATIVE_ISSUANCE');
    if (current.reconsideration) {
      const predecessor = decision.supersedesDecisionId;
      requireValue(
        predecessor && predecessor === current.decisionHeadId && this.#meritsReady(w, current),
        'RECONSIDERATION_SOURCE_MISMATCH',
      );
      const old = this.#row(w, 'decision-status', predecessor).value;
      requireValue(
        old.reviewStatus === 'REVIEW_REQUIRED' && old.currentHeadId === predecessor,
        'RECONSIDERATION_SOURCE_MISMATCH',
      );
      const rev = BigInt(old.statusRevision) + 1n;
      save('decision-status', predecessor, rev, {
        ...old,
        statusRevision: String(rev),
        currentHeadId: decisionId,
        reviewStatus: 'SUPERSEDED',
      });
    }
    const ref = save('decisions', decisionId, 1, validateRecord('DecisionRecord', decision));
    const effectStatus = proposal.effects.some((e) => e.kind === 'MANUAL_OUTCOME_ONLY')
      ? 'MANUAL_RECONCILIATION_REQUIRED'
      : 'PENDING';
    const noticePin = pinNoticePolicy(this.db, w, decision, current, policy, bundle);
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
      requireValue(this.clock() < Date.parse(variation.validUntil), 'OFFICE_COPY_DELIVERY_CHANGE_INVALID');
      if (variation.correction)
        requireValue(this.clock() <= Date.parse(variation.correction.dueAt), 'OFFICE_COPY_CORRECTION_OVERDUE');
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
      ...(decision.recordOrigin === 'NATIVE_ISSUANCE' &&
        proposal.effects[0].kind === 'AUTHORIZE_TIME_RELIEF' && {
          exhibitionClockPapers: this.#row(w, 'exhibition-clock-papers', proposal.proposalId).value,
        }),
      ...(proposal.effects[0].kind === 'SET_ENTRY_STATUS' && {
        entryInputs: this.#row(w, 'entry-decision-inputs', proposal.proposalId).value,
        entryReceipts: {},
      }),
    });
    this.#change(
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
  get(w, actor, kind, id, revision) {
    const value = this.#get(w, actor, kind, id, revision);
    if (kind !== 'cases' || !value.relatedCaseIds.length) return value;
    const relatedCaseIds = value.relatedCaseIds.filter((linked) => {
      try {
        this.#get(w, actor, 'cases', linked);
        return true;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return false;
      }
    });
    return { ...value, relatedCaseIds };
  }
  #hasOpenAppeal(w, meetId, decisionId) {
    return !!this.db
      .prepare(
        `
          SELECT 1 FROM case_receipts r WHERE workspace=? AND meet_id=? AND json_extract(record,'$.appealedDecisionId')=?
          AND COALESCE((SELECT json_extract(c.record,'$.closureRecord.closure') FROM procedure_case_changes c
            WHERE c.workspace=r.workspace AND c.case_id=r.case_id ORDER BY c.revision DESC LIMIT 1),'OPEN')
              NOT IN ('RESOLVED','INADMISSIBLE','WITHDRAWAL_ACCEPTED') LIMIT 1`,
      )
      .get(w, meetId, decisionId);
  }
  #routeOptions(w, actor, current) {
    const id = current.caseId;
    const actions = { routePolicyIds: [] };
    let policies;
    if (current.caseKind === 'APPEAL') {
      try {
        const appeal = this.#appealBasis(w, actor, current);
        policies = [appeal.remandRule && this.#confirmedAdmission(w, current) ? appeal.meritsPin : appeal.authority];
      } catch (error) {
        if (!(error instanceof ApiError) || ![403, 409].includes(error.status)) throw error;
        return actions;
      }
    } else {
      policies = this.db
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
        const { policy, appeal, manifest, appealMerits, admissionId } = this.#context(
          w,
          actor,
          id,
          'RouteCase',
          policyId,
        );
        if (appeal) {
          Object.assign(actions, this.#appealDesk(w, actor, appeal));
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
  caseDesk(w, actor, id) {
    const current = this.get(w, actor, 'cases', id);
    const decisionId = current.decisionHeadId;
    const decision = decisionId && this.#row(w, 'decisions', decisionId).value;
    const status = decisionId && this.#row(w, 'decision-status', decisionId).value;
    const reviewedRevision = decision?.proposal.expectedCaseRevision ?? '0';
    const variation = decision?.proposal.effects[0].payload.officeCopyDelivery;
    const correction =
      this.entries.available &&
      this.db
        .prepare(
          `SELECT entry_id FROM case_entries
      WHERE workspace=? AND case_id=? AND revision>? AND operation='RecordPartySubmission'
      AND json_extract(CAST(record_bytes AS TEXT),'$.submissionKind')='TRANSLATION'
      AND json_extract(CAST(record_bytes AS TEXT),'$.translation.translationRevision')!='1'
      ORDER BY revision DESC LIMIT 1`,
        )
        .get(w, id, BigInt(reviewedRevision));
    const rehearing = current.remandDecisionId && filedRemand(this.db, w, id);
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
            this.clock(),
            variation.correction ? officeCopyInspectionTime(this.db, w, decision) : undefined,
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
    if (this.readOnly || current.lifecycle === 'CLOSED' || this.#unresolved(w, id, actor.personId))
      return { ...current, deskActions: actions };
    if (
      current.lifecycle === 'OPEN' ||
      pendingHearing(current) ||
      (!current.appealAdmissionDecisionId && this.#confirmedAdmission(w, current))
    )
      Object.assign(actions, this.#routeOptions(w, actor, current));
    if (current.lifecycle !== 'OPEN') {
      let policy, bundle, appeal;
      try {
        ({ policy, bundle, appeal } = this.#context(w, actor, id, 'ReadCase'));
        if (appeal) Object.assign(actions, this.#appealDesk(w, actor, appeal));
      } catch (error) {
        if (!(error instanceof ApiError) || ![403, 409].includes(error.status)) throw error;
        return { ...current, deskActions: actions };
      }
      const can = (op) => this.#authorized(w, actor.personId, current.scope, policy, op);
      const applied = status?.effectStatus === 'APPLIED';
      if (decisionId && (can('ConfirmDecisionApplication') || can('IssueDecision'))) {
        const outbox = this.#row(w, 'decision-outbox', decisionId).value;
        if (outbox.entryInputs) {
          const changedEntryIds = outbox.entryInputs
            .filter((input) => {
              const receipt = outbox.entryReceipts[input.effectId];
              return (
                receipt?.status === 'APPLIED' &&
                !this.venueResults.matchesEntry(input, receipt.resultRevisionId, receipt.submissionId)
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
        else if (applied && status.reviewStatus === 'CURRENT' && !status.stayedEffectIds.length) {
          const effects = this.#row(w, 'decisions', decisionId).value.proposal.effects;
          if (effects.length === 1 && effects[0].kind === 'REFERRAL_ONLY')
            actions.referralAuthorities = [effects[0].payload.externalAuthorityName];
        }
      }
      if (
        can('CloseProcedureCase') &&
        applied &&
        current.lifecycle === 'DECIDED' &&
        canCloseDecidedCase({
          venueResults: this.venueResults,
          current,
          status,
          decision: this.#row(w, 'decisions', decisionId).value,
          outbox: this.#row(w, 'decision-outbox', decisionId).value,
          bundle,
          hasOpenAppeal: (rid) => this.#hasOpenAppeal(w, actor.meetId, rid),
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
          const outbox = this.#row(w, 'decision-outbox', decisionId).value;
          if (applicationConfirmed(decisionId, status, outbox) && outbox.applicationReceiptIds?.length === 1) {
            actions.canCloseHandover = true;
            actions.canCloseAfterReferral = !hasPendingReview(decision, status, bundle, (id) =>
              this.#hasOpenAppeal(w, actor.meetId, id),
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
  #get(w, actor, kind, id, revision) {
    requireValue(this.available && publicKinds.includes(kind), 'NOT_FOUND', 404);
    requireValue(revision === undefined || kind === 'panels' || kind === 'advancements', 'INVALID_REVISION', 422);
    if (kind === 'individual-reviews') return this.#individualReview(w, actor, id);
    const item =
      kind === 'cases'
        ? { caseId: id }
        : this.#row(w, kind, id, revision === undefined ? null : BigInt(validateRecord('Counter', revision)));
    if (kind === 'advancements') {
      this.#context(w, actor, item.caseId, 'ConfirmAdvancement', undefined, true);
      const status = this.#row(w, 'decision-status', item.value.authorityDecisionId).value;
      return advancementState(this.db, w, item.value, status);
    }
    if (
      kind === 'external-verifications' ||
      (kind === 'decisions' && item.value.recordOrigin === 'VERIFIED_EXTERNAL_FACT')
    ) {
      const audit =
        kind === 'external-verifications'
          ? item
          : this.#row(w, 'external-verifications', item.value.authority.externalVerificationId);
      requireValue(audit.caseId === item.caseId, 'NOT_FOUND', 404);
      const { current, canReview, recorders } = this.#noticeContext(w, actor, item.caseId, audit.value.decisionId);
      if (canReview || (kind === 'decisions' && recorders.length)) return item.value;
      requireValue(
        audit.value.verifiedByPersonId === actor.personId && audit.value.verifiedByPrincipalId === actor.principalId,
        'MANDATE_REQUIRED',
        403,
      );
      const pin = audit.value.review.verifierAppointment;
      requireAppointment(
        this.db,
        { ...actor, appointmentId: pin.appointmentId, appointmentGeneration: pin.generation },
        current.scope,
        'VerifyExternalDecision',
        this.clock(),
        'MANDATE_REQUIRED',
      );
      return item.value;
    }
    if (['notices', 'decision-status', 'decisions', 'cases'].includes(kind)) {
      const { current } = this.#receipt(w, actor, item.caseId);
      const decisionId = kind === 'cases' ? current.decisionHeadId : kind === 'notices' ? item.value.decisionId : id;
      if (decisionId) {
        const context = this.#noticeContext(w, actor, item.caseId, decisionId);
        if (
          context.recorders.length ||
          context.canReview ||
          this.#copyCorrectionAuthority(w, actor, current, context.decision).mandates.length
        )
          return kind === 'cases' ? current : item.value;
        requireValue(kind !== 'notices', 'MANDATE_REQUIRED', 403);
      }
    }
    if (
      kind === 'cases' &&
      !this.db.prepare("SELECT 1 FROM procedure_records WHERE workspace=? AND kind='routing' AND id=?").get(w, id)
    ) {
      const { current } = this.#receipt(w, actor, id);
      requireValue(
        this.#assignments(w, current.scope).some(
          (a) =>
            a.personId === actor.personId &&
            this.#active(a, current.scope) &&
            a.eligibleFunctions.includes('RouteCase'),
        ),
        'MANDATE_REQUIRED',
        403,
      );
      return current;
    }
    let context;
    try {
      context = this.#context(w, actor, item.caseId, kind === 'cases' ? 'ReadCase' : null);
    } catch (error) {
      if (kind !== 'cases' || !(error instanceof ApiError) || ![403, 409].includes(error.status)) throw error;
      const { current } = this.#receipt(w, actor, item.caseId);
      if (error.status === 409 && current.referral && ['REFERRED', 'CLOSED'].includes(current.lifecycle)) {
        // Read the filed disposition under its adopted edition and the reader's present assignment.
        return this.#context(w, actor, item.caseId, 'ReadCase', undefined, true).current;
      }
      if (
        current.caseKind === 'APPEAL' &&
        this.#confirmedAdmission(w, current) &&
        this.#routeOptions(w, actor, current).routePolicyIds.length
      )
        return current;
      if (!pendingHearing(current) || !this.#routeOptions(w, actor, current).hearingPolicies?.length) throw error;
      return current;
    }
    const { current, policy } = context;
    if (kind === 'deliberations') return this.#viewer(w, actor, context, item.value);
    if (kind === 'application-receipts')
      requireValue(
        ['RecordDecisionApplication', 'ConfirmDecisionApplication'].some((op) =>
          this.#authorized(w, actor.personId, current.scope, policy, op),
        ),
        'MANDATE_REQUIRED',
        403,
      );
    if (kind === 'decisions' && !item.value.authority.ballotCutId) throw new ApiError(403, 'MANDATE_REQUIRED');
    if (kind === 'ballot-cuts' || kind === 'decisions') {
      const seal =
        kind === 'ballot-cuts' ? item.value : this.#row(w, 'ballot-cuts', item.value.authority.ballotCutId).value;
      const panel = this.#row(w, 'panels', seal.panelId, BigInt(seal.panelRevision)).value;
      const allowed = (op) => this.#authorized(w, actor.personId, current.scope, policy, op);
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
  list(w, actor, kind, after, limit) {
    requireValue(
      publicKinds.includes(kind) && actor.permission === 'procedure-official' && actor.workspaceId === w,
      'NOT_FOUND',
      404,
    );
    const ids = [];
    if (!this.available || !actor.caseIds?.length) return ids;
    const storedKind = kind === 'individual-reviews' ? 'decision-proposals' : kind;
    const query =
      kind === 'cases'
        ? 'SELECT case_id AS id FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id>? AND case_id IN (SELECT value FROM json_each(?)) ORDER BY case_id'
        : 'SELECT DISTINCT id FROM procedure_records WHERE workspace=? AND kind=? AND id>? AND case_id IN (SELECT value FROM json_each(?)) ORDER BY id';
    for (const { id } of this.db
      .prepare(query)
      .iterate(w, kind === 'cases' ? actor.meetId : storedKind, after ?? '', JSON.stringify(actor.caseIds))) {
      try {
        this.get(w, actor, kind, id);
        ids.push(id);
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
      }
      if (ids.length === limit) break;
    }
    return ids;
  }
}
