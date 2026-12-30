// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The case side of the procedure store (deliberation.mjs): an official's assigned case, its procedure records and
// the writes a procedure command makes. Each function takes the DeliberationStore as `store` and uses its ledger
// (`db`), case entries, clock and case revision hook.
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { requireValue, resourceRef, validateRecord } from '../../wire.mjs';
import { effectOwnerBindings } from '../authority/effect-owners.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';
import {
  appendCaseChange,
  appliedReceipt,
  decisionClosures,
  isApplied,
  isCurrentDecision,
  isUnstayed,
  procedureRecord,
  recordProcedureCommand,
  saveDecisionStatus,
  saveNextProcedureRecord,
  saveProcedureRecord,
} from '../cases/procedure-records.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

export function distinct(ids) {
  return new Set(ids).size === ids.length;
}
export function sameIds(a, b) {
  return distinct(a) && distinct(b) && isDeepStrictEqual([...a].sort(), [...b].sort());
}
export function hashRecord(record, field) {
  const { [field]: _ignored, ...body } = record;
  return digest(body);
}
/** Fields committed to the case digest at issuance, in their original order. */
export function issuanceEvent({ decisionId, authority, proposal }) {
  return {
    decisionId,
    cutDigest: authority.ballotCutDigest ?? proposal.evidenceCutDigest,
    proposalDigest: proposal.proposalDigest,
  };
}

export function initialEffectStatus(proposal) {
  return proposal.effects.some((e) => e.kind === 'MANUAL_OUTCOME_ONLY') ? 'MANUAL_RECONCILIATION_REQUIRED' : 'PENDING';
}

export function orderedEffectIds(proposal) {
  return proposal.effects.map((e) => e.effectId);
}

/** The outbox pins the order, not just membership of the effect set. */
export function matchesDecisionOutbox(outbox, decision) {
  return (
    outbox.decisionId === decision.decisionId && isDeepStrictEqual(outbox.effects, orderedEffectIds(decision.proposal))
  );
}

export function hasDecisionBasis(proposal) {
  return Boolean(
    proposal.findings.trim() &&
    proposal.reasoning.trim() &&
    proposal.ruleRefs.length > 0 &&
    proposal.ruleRefs.every((ref) => ref.edition.trim() && ref.clause.trim()),
  );
}
export function requiresExternalClassification(current, proposal) {
  return (
    current.caseKind === 'CLASSIFICATION_REFERRAL' && proposal.effects.some((effect) => effect.kind !== 'REFERRAL_ONLY')
  );
}

/** @param {DeliberationStore} store */
export function requireRecord(store, w, kind, id, revision = null) {
  requireValue(store.available, 'NOT_FOUND', 404);
  const row = procedureRecord(store.db, w, kind, id, revision);
  requireValue(row, 'NOT_FOUND', 404);
  return row;
}

/** @param {DeliberationStore} store */
export function assignedCase(store, w, actor, id) {
  requireValue(
    actor.permission === 'procedure-official' &&
      actor.workspaceId === w &&
      actor.personId &&
      actor.caseIds?.includes(id),
    'NOT_FOUND',
    404,
  );
  const row = filedReceipt(store.db, w, id, { meetId: actor.meetId });
  requireValue(row, 'NOT_FOUND', 404);
  return { owner: row.owner, current: store.entries.project(w, JSON.parse(row.record)) };
}

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').RouteCaseCommand['payload'] & import('@sasakiuri/saika-protocol/v3').RoutingPolicyPin &
 *   {issuedBy: string, appealReview?: import('@sasakiuri/saika-protocol/v3').AppealReview}} FiledRouting
 */
/**
 * @param {DeliberationStore} store
 * @returns {FiledRouting}
 */
export function currentRouting(store, w, caseId) {
  return requireRecord(store, w, 'routing', caseId).value;
}

/** @param {DeliberationStore} store */
export function changeCase(store, w, current, patch, event) {
  const record = appendCaseChange(store.db, w, current, patch, event);
  store.onCaseRevision?.({
    caseId: current.caseId,
    receiptNumber: current.receiptNumber,
    caseRevision: record.caseRevision,
    caseDigest: record.caseDigest,
  });
}

/** @param {DeliberationStore} store */
export function saveRecord(store, w, caseId, kind, id, version, body, actor, previousCaseId = caseId) {
  return saveProcedureRecord(store.db, w, {
    caseId,
    kind,
    id,
    version,
    record: body,
    actor: actor.personId,
    at: new Date(store.clock()).toISOString(),
    previousCaseId,
  });
}

/** @param {DeliberationStore} store */
export function saveNextRecord(store, w, caseId, kind, id, body, actor) {
  return saveNextProcedureRecord(store.db, w, {
    caseId,
    kind,
    id,
    record: body,
    actor: actor.personId,
    at: new Date(store.clock()).toISOString(),
  });
}

/** @param {DeliberationStore} store */
export function saveStatusRecord(store, w, caseId, status, changes, actor) {
  return saveDecisionStatus(store.db, w, {
    caseId,
    status,
    changes,
    actor: actor.personId,
    at: new Date(store.clock()).toISOString(),
  });
}

/** @param {DeliberationStore} store */
export function unresolvedConflict(store, w, caseId, personId) {
  return !!store.db
    .prepare(
      `SELECT 1 FROM procedure_records d WHERE d.workspace=? AND d.case_id=? AND d.kind='conflicts'
    AND json_extract(d.record,'$.personId')=? AND NOT EXISTS (
      SELECT 1 FROM procedure_records r WHERE r.workspace=d.workspace AND r.case_id=d.case_id AND r.kind='conflict-resolutions'
      AND r.id=d.id AND json_extract(r.record,'$.outcome')='NOT_RECUSED') LIMIT 1`,
    )
    .get(w, caseId, personId);
}

/** @param {DeliberationStore} store */
export function meritsReady(store, w, current) {
  if (!current.reconsideration) return !current.decisionHeadId;
  const { authorizationDecisionId, previousDecisionId } = current.reconsideration;
  const permit = requireRecord(store, w, 'decision-status', authorizationDecisionId).value;
  return (
    current.lifecycle === 'ROUTED' &&
    current.decisionHeadId === previousDecisionId &&
    !hasOpenAppeal(store, w, current.scope.meetId, previousDecisionId) &&
    isApplied(permit) &&
    isCurrentDecision(permit, authorizationDecisionId) &&
    isUnstayed(permit)
  );
}

/** @param {DeliberationStore} store */
export function recordCommand(store, w, id, actor, commandId, bytes, at = new Date(store.clock()).toISOString()) {
  recordProcedureCommand(store.db, w, id, {
    commandId,
    personId: actor.personId,
    principalId: actor.principalId,
    at,
    bytes,
  });
}

/** @param {DeliberationStore} store */
/**
 * What applying a decision writes in its own case: its status, the case's procedure records and the command as
 * received. `at` is when the command is recorded (default: when it is) and `evidenceScope` the scope the evidence a
 * receipt cites is read in.
 * @param {DeliberationStore} store
 */
export function applicationRecords(store, { w, actor, cmd, bytes, rid, caseId, get }, { at, evidenceScope }) {
  return {
    status: get('decision-status', rid),
    save: (kind, id, version, body) => saveRecord(store, w, caseId, kind, id, version, body, actor),
    saveNext: (kind, id, body) => saveNextRecord(store, w, caseId, kind, id, body, actor),
    saveStatus: (value, changes) => saveStatusRecord(store, w, caseId, value, changes, actor),
    recordActor: () => recordCommand(store, w, caseId, actor, cmd.commandId, bytes, at),
    verifyEvidence: (ref) => store.blobs.content(w, actor.principalId, ref.digest, evidenceScope),
  };
}

export function hasOpenAppeal(store, w, meetId, decisionId) {
  return !!store.db
    .prepare(
      `
        SELECT 1 FROM case_receipts r WHERE workspace=? AND meet_id=? AND json_extract(record,'$.appealedDecisionId')=?
        AND COALESCE((SELECT json_extract(c.record,'$.closureRecord.closure') FROM procedure_case_changes c
          WHERE c.workspace=r.workspace AND c.case_id=r.case_id ORDER BY c.revision DESC LIMIT 1),'OPEN')
            NOT IN (${decisionClosures.map(() => '?').join(',')}) LIMIT 1`,
    )
    .get(w, meetId, decisionId, ...decisionClosures);
}

/**
 * Records a confirmed application: the decision's outbox and status are APPLIED with the receipts.
 * @param {{ saveNext: Function, saveStatus: Function }} records
 * @param {string} decisionId
 * @param {any} outbox
 * @param {any} status
 * @param {string[]} receiptIds
 * @param {object} statusChanges Further status changes, such as clearing the pending targets.
 */
export function recordConfirmedApplication(
  { saveNext, saveStatus },
  decisionId,
  outbox,
  status,
  receiptIds,
  statusChanges,
) {
  saveNext('decision-outbox', decisionId, {
    ...outbox,
    applicationState: 'APPLIED',
    applicationReceiptIds: receiptIds,
  });
  return saveStatus(status, { effectStatus: 'APPLIED', ...statusChanges });
}

/**
 * Verifies that a RecordDecisionApplication or ConfirmDecisionApplication targets the current issued decision
 * and is not blocked by an active stay. Returns whether the command confirms application, the request payload,
 * and the proposal's targetSetDigest.
 */
export function requireCurrentApplicationDecision({
  cmd,
  decision,
  current,
  status,
  allowExternal = false,
  admissibilityCheck = null,
  allowManualStay = false,
  outbox = null,
  requireTargetSet = false,
  extraCurrent = true,
}) {
  const confirming = cmd.operation ? cmd.operation === 'ConfirmDecisionApplication' : !cmd.payload.receipt;
  const request = confirming ? cmd.payload : cmd.payload.receipt;
  const { proposal, decisionId, decisionRevision } = decision;
  const targetSetDigest = digest(proposal.affectedTargets);
  requireValue(
    decision.statusAtRecord === 'ISSUED' &&
      (allowExternal
        ? ['NATIVE_ISSUANCE', 'VERIFIED_EXTERNAL_FACT'].includes(decision.recordOrigin)
        : decision.recordOrigin === 'NATIVE_ISSUANCE') &&
      current.decisionHeadId === decisionId &&
      current.lifecycle === 'DECIDED' &&
      (admissibilityCheck ? admissibilityCheck(current) : current.admissibility === 'ADMISSIBLE') &&
      status.currentHeadId === decisionId &&
      status.reviewStatus === 'CURRENT' &&
      request.decisionRevision === decisionRevision &&
      request.decisionId === decisionId &&
      (!outbox || matchesDecisionOutbox(outbox, decision)) &&
      (!requireTargetSet || request.targetSetDigest === targetSetDigest) &&
      (allowManualStay || !status.stayedEffectIds.length) &&
      extraCurrent,
    'DECISION_NOT_CURRENT',
  );
  if (allowManualStay && status.stayedEffectIds.length) {
    const known = new Set(proposal.effects.map((item) => item.effectId));
    requireValue(
      proposal.effects.every((item) => item.kind === 'MANUAL_OUTCOME_ONLY') &&
        status.stayedEffectIds.every((id) => known.has(id)),
      'DECISION_NOT_CURRENT',
    );
    requireValue(!confirming && !status.stayedEffectIds.includes(request.effectId), 'DECISION_EFFECT_STAYED');
  }
  return { confirming, request, targetSetDigest };
}

/** Verifies the actor holds the owner mandate binding for `effectKind` matching `expectedOwner`. */
export function requireEffectOwnerMandate(
  actor,
  effectKind,
  expectedOwner,
  { code = 'TARGET_OWNER_MANDATE_REQUIRED', status = 403 } = {},
) {
  const bindingField = effectOwnerBindings[effectKind]?.field;
  const binding = bindingField && actor[bindingField];
  requireValue(binding?.nodeId === expectedOwner.nodeId && binding.epoch === expectedOwner.epoch, code, status);
}

/** Builds the expected ApplicationReceipt for `decision` and verifies `receipt` matches it exactly. */
export function verifyAppliedReceipt(
  decision,
  receipt,
  targetDetails,
  { validate = true, requireEvidence = false } = {},
) {
  const built = appliedReceipt(decision, { ...targetDetails, evidenceRefs: receipt.evidenceRefs });
  const expected = validate ? validateRecord('ApplicationReceipt', built) : built;
  requireValue(
    isDeepStrictEqual(expected, receipt) && (!requireEvidence || receipt.evidenceRefs.length > 0),
    'APPLICATION_RECEIPT_MISMATCH',
  );
  return expected;
}

/**
 * Both entry reports and manual outcomes advance one effect at a time.
 * Callers handle exact replays before checking a new revision.
 * @param {{ status: string, revision: string } | null | undefined} previous
 * @param {string} revision
 */
export function requireNextApplicationRevision(previous, revision) {
  requireValue(
    previous?.status !== 'APPLIED' && revision === String(BigInt(previous?.revision ?? '0') + 1n),
    'APPLICATION_REVISION_STALE',
  );
}

/** Verifies that the confirmed receipt IDs match the expected set exactly. */
export function requireReceiptSet(expectedIds, actualIds, extra = true) {
  requireValue(
    extra &&
      expectedIds.every(Boolean) &&
      expectedIds.length === actualIds.length &&
      isDeepStrictEqual([...expectedIds].sort(), [...actualIds].sort()),
    'APPLICATION_RECEIPT_SET_MISMATCH',
  );
}

/**
 * Handles idempotent already-APPLIED return, pending status check, and confirmed application writes.
 * @param {{ saveNext: Function, saveStatus: Function, recordActor: Function }} context
 * @param {{
 *   decisionId: string,
 *   outbox: any,
 *   status: any,
 *   receiptIds: string[],
 *   alreadyApplied: boolean,
 *   statusReady?: boolean,
 *   beforeConfirm?: () => void,
 *   statusChanges?: Record<string, any>,
 * }} options
 */
export function confirmRecordedApplication(
  context,
  {
    decisionId,
    outbox,
    status,
    receiptIds,
    alreadyApplied,
    statusReady,
    beforeConfirm,
    statusChanges = { pendingTargetIds: [] },
  },
) {
  if (alreadyApplied) return resourceRef('decision-status', decisionId);
  if (statusReady !== undefined) requireValue(statusReady, 'APPLICATION_STATUS_STALE');
  beforeConfirm?.();
  context.recordActor();
  return recordConfirmedApplication(context, decisionId, outbox, status, receiptIds, statusChanges);
}
