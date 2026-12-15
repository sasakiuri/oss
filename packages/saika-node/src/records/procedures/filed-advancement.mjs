// SPDX-License-Identifier: MIT
import { readNativePublicationHead } from '../../publication-source.mjs';
import { ApiError } from '../../wire.mjs';
import { draftArchivedSelection } from '../archive/archive-selection.mjs';
import { procedureRecord } from '../cases/procedure-records.mjs';

import { recordCommand, requireRecord, requireValue, saveRecord, unresolvedConflict } from './procedure-case.mjs';
import { procedureContext } from './procedure-context.mjs';
import { activeAppointment, officialAppointments } from './procedure-mandates.mjs';

export function filedAdvancement(db, actor, decision, ruling, payload, appointment, confirmedAt) {
  const { publicationId, roundId, revisedListDigest } = ruling;
  const draft = draftArchivedSelection(db, actor, publicationId, roundId);
  if (
    draft.state !== 'FILED_SELECTION' ||
    draft.withdrawalRuling.decisionId !== decision.decisionId ||
    revisedListDigest !== payload.startListDigest ||
    payload.resultCandidateIds.length !== 1 ||
    payload.resultCandidateIds[0] !== draft.candidateId ||
    !draft.openingRule ||
    !draft.list.nextRound?.runId ||
    !draft.sourceRevisions.every(Boolean)
  )
    throw new ApiError(409, 'ADVANCEMENT_SOURCE_MISMATCH');
  const previous = procedureRecord(db, actor.workspaceId, 'advancements', payload.advancementId);
  const last = previous?.value;
  if (last && payload.expectedAdvancementRevision === '0') throw new ApiError(409, 'ADVANCEMENT_ALREADY_RECORDED');
  if ((last?.revision ?? '0') !== payload.expectedAdvancementRevision)
    throw new ApiError(409, 'ADVANCEMENT_REVISION_MISMATCH');
  const other = db
    .prepare(
      `SELECT 1 FROM procedure_records WHERE workspace=? AND kind='advancements' AND id<>? AND
      (json_extract(record,'$.selection.runId')=? OR
      (json_extract(record,'$.selection.scopeId')=? AND json_extract(record,'$.selection.roundId')=?)) LIMIT 1`,
    )
    .get(actor.workspaceId, payload.advancementId, draft.list.nextRound.runId, draft.scopeId, roundId);
  if (other) throw new ApiError(409, 'ADVANCEMENT_ALREADY_RECORDED');
  if (
    last &&
    (!last.selection ||
      !['CONFIRMED', 'REVIEW_REQUIRED'].includes(last.status) ||
      last.selection.scopeId !== draft.scopeId ||
      last.selection.roundId !== roundId ||
      last.selection.runId !== draft.list.nextRound.runId ||
      last.authorityDecisionId === decision.decisionId ||
      last.selection.publicationId === publicationId ||
      BigInt(last.selection.edition) >= BigInt(draft.edition) ||
      ruling.roundStatus?.state !== 'NOT_STARTED')
  )
    throw new ApiError(409, 'ADVANCEMENT_CORRECTION_MISMATCH');
  const row = db
    .prepare('SELECT dependencies FROM candidate_reservations WHERE workspace=? AND candidate=?')
    .get(actor.workspaceId, draft.candidateId);
  const record = {
    advancementId: payload.advancementId,
    revision: String(BigInt(payload.expectedAdvancementRevision) + 1n),
    sourceDependencies: JSON.parse(row.dependencies),
    startListDigest: revisedListDigest,
    authorityDecisionId: decision.decisionId,
    status: 'CONFIRMED',
    selection: {
      publicationId,
      candidateId: draft.candidateId,
      scopeId: draft.scopeId,
      roundId,
      runId: draft.list.nextRound.runId,
      edition: draft.edition,
      sourceCutDigest: draft.sourceCutDigest,
      documentDigest: draft.documentDigest,
      entries: draft.list.entryIds.map((entryId, i) => ({ entryId, resultRevisionId: draft.sourceRevisions[i] })),
      policy: {
        method: 'FIXED_PLACES_BY_ISSUED_RANK',
        places: draft.places,
        ruleRef: draft.ruleRef,
        openingScoreRules: [draft.openingRule],
      },
      confirmedAt,
      personId: actor.personId,
      principalId: actor.principalId,
      appointmentId: appointment.appointmentId,
      appointmentGeneration: appointment.generation,
      decisionDigest: draft.withdrawalRuling.decisionDigest,
    },
  };
  return { record, previousCaseId: previous?.caseId };
}

export function advancementState(db, workspace, record, status) {
  const { publicationId, scopeId, roundId } = record.selection;
  const head = readNativePublicationHead(db, workspace, publicationId);
  const latest = db
    .prepare(
      `SELECT id FROM procedure_records WHERE workspace=? AND kind='selection-withdrawals'
    AND json_extract(record,'$.scopeId')=? AND json_extract(record,'$.roundId')=? ORDER BY rowid DESC LIMIT 1`,
    )
    .get(workspace, scopeId, roundId);
  if (
    head?.head !== publicationId ||
    head.state !== 'CURRENT' ||
    latest?.id !== record.authorityDecisionId ||
    status.currentHeadId !== record.authorityDecisionId ||
    status.reviewStatus !== 'CURRENT' ||
    status.stayedEffectIds.length ||
    status.effectStatus !== 'APPLIED'
  )
    return { ...record, status: 'REVIEW_REQUIRED' };
  return record;
}

/** ConfirmAdvancement: an appointed official confirms the advancement filed under a withdrawal ruling. */
export function confirmAdvancement(store, w, actor, cmd, bytes) {
  const { operation: op, payload: x, commandId } = cmd;
  requireValue(cmd.targetId === x.advancementId, 'COMMAND_TARGET_MISMATCH', 422);
  const { caseId, value: decision } = requireRecord(store, w, 'decisions', x.authorityDecisionId);
  const { current, policy } = procedureContext(store, w, actor, caseId, op, decision.proposal.procedurePolicyId);
  requireValue(current.decisionHeadId === decision.decisionId, 'DECISION_NOT_CURRENT');
  requireValue(!unresolvedConflict(store, w, caseId, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
  requireValue(policy.selectionWithdrawalRule, 'ADVANCEMENT_APPROVAL_REQUIRED');
  const mandates = officialAppointments(store, w, current.scope).filter(
    (a) =>
      a?.personId === actor.personId &&
      activeAppointment(store, a, current.scope) &&
      policy.authorityRoles.includes(a.role) &&
      a.eligibleFunctions.includes(op),
  );
  requireValue(mandates.length === 1, 'SELECTION_APPOINTMENT_REQUIRED', 403);
  const ruling = requireRecord(store, w, 'selection-withdrawals', decision.decisionId).value;
  const { record, previousCaseId } = filedAdvancement(
    store.db,
    actor,
    decision,
    ruling,
    x,
    mandates[0],
    new Date(store.clock()).toISOString(),
  );
  if (previousCaseId && previousCaseId !== caseId)
    procedureContext(store, w, actor, previousCaseId, op, undefined, true);
  recordCommand(store, w, caseId, actor, commandId, bytes);
  return saveRecord(store, w, caseId, 'advancements', x.advancementId, record.revision, record, actor, previousCaseId);
}
