// SPDX-License-Identifier: MIT
// @ts-check
// The commands of a procedure official, one entry per operation, and the checks every case command passes first.
import { requireValue, validateRecord } from '../../wire.mjs';

import { freezeCaseRecord, panelCommand } from './case-record.mjs';
import { disposeCase, linkCases, routeCase } from './case-routing.mjs';
import { conflictDeclaration } from './conflicts.mjs';
import { applyDecision } from './decision-application.mjs';
import { recordNotice } from './decision-notices.mjs';
import { confirmAdvancement } from './filed-advancement.mjs';
import {
  meritsReady,
  recordCommand,
  requireRecord,
  saveRecord,
  saveStatusRecord,
  unresolvedConflict,
} from './procedure-case.mjs';
import { hearingEligible, procedureContext } from './procedure-context.mjs';
import { draftDecision, recordConsultation } from './proposals.mjs';
import { individualDecision, openPanelDeliberation, panelVote } from './voting.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/**
 * @typedef {import('./procedure-context.mjs').ProcedureContext} ProcedureContext
 * @typedef {object} CaseCommand A command on one case after the shared checks, as its handler receives it.
 * @property {string} w The workspace.
 * @property {any} actor
 * @property {any} cmd
 * @property {any} x The command payload.
 * @property {string} op The operation.
 * @property {string} commandId
 * @property {string} id The case.
 * @property {ProcedureContext} ctx
 * @property {any} [deliberation] The deliberation a ballot command names.
 * @property {boolean} [handoff] RouteCase: the admitted appeal moves to its merits authority.
 * @property {(kind: string, id: string, version: any, body: any) => any} save Saves a record on the case.
 * @property {(status: any, changes: object) => any} saveStatus Saves the next status of a decision on the case.
 * @property {(kind: string, id: string) => any} get Reads the head of a record on the case.
 */
/**
 * @typedef {DirectOperation | CaseOperation} ProcedureOperation
 * @typedef {object} DirectOperation
 * @property {'direct'} stage
 * @property {(store: DeliberationStore, w:string, actor:any, cmd:any, bytes:Buffer)=>any} handle
 *
 * @typedef {object} CaseOperation
 * @property {'disposition' | 'routing' | 'hearing'} stage Receives a CaseCommand after the shared checks:
 *   `disposition` on an open or decided case, `routing` also once the case is not referred and is ready for a
 *   ruling, `hearing` also once the case is admitted for a hearing.
 * @property {(store: DeliberationStore, w: string, x: any) => { id: string, deliberation?: any }} [caseOf] The case
 *   of a payload without a case ID. Default: the deliberation named by its ballot or proposal.
 * @property {boolean} [declaresConflict] The command may be filed by an official with an unresolved conflict.
 * @property {boolean} [pinnedByReconsideration] Unavailable while the case is reopened for reconsideration.
 * @property {(ctx: ProcedureContext) => boolean} [handoff] Whether the command hands an admitted appeal to its merits authority.
 * @property {(store: DeliberationStore,c:CaseCommand)=>any} handle
 */

/**
 * The case of the `kind` record that the payload's `field` names.
 * @param {string} kind
 * @param {string} field
 * @returns {CaseOperation['caseOf']}
 */
const recordCase = (kind, field) => (store, w, x) => ({ id: requireRecord(store, w, kind, x[field]).caseId });

/** @param {DeliberationStore} store */
function deliberationCase(store, w, x) {
  let deliberation;
  const packet = x.ballot ?? x.castingVote;
  if (packet) {
    const pd = packet.decisionProposalDigest ?? packet.proposalDigest;
    const row = store.db
      .prepare(
        "SELECT id,case_id FROM procedure_records WHERE workspace=? AND kind='decision-proposals' AND json_extract(record,'$.proposalDigest')=?",
      )
      .get(w, pd);
    requireValue(row, 'NOT_FOUND', 404);
    deliberation = requireRecord(store, w, 'deliberations', row.id).value;
  } else deliberation = requireRecord(store, w, 'deliberations', x.proposalId).value;
  return { id: deliberation.caseId, deliberation };
}

/**
 * A handler that decides an individual policy's command itself and passes a panel's command to `panel`.
 * @param {(store: DeliberationStore, c: CaseCommand) => any} panel
 * @returns {(store: DeliberationStore, c: CaseCommand) => any}
 */
const individualOrPanel = (panel) => (store, c) =>
  c.ctx.policy.method === 'INDIVIDUAL' ? individualDecision(store, c) : panel(store, c);

/**
 * The operations of a procedure official, in the order of the roles registry.
 * @satisfies {Partial<Record<import('@sasakiuri/saika-protocol/v3').Command['operation'],ProcedureOperation>>}
 */
export const procedureOperations = Object.freeze({
  ConfirmAdvancement: { stage: 'direct', handle: confirmAdvancement },
  RecordConflictDeclaration: { stage: 'routing', declaresConflict: true, handle: conflictDeclaration },
  ResolveConflictDeclaration: {
    stage: 'routing',
    caseOf: recordCase('conflicts', 'declarationId'),
    handle: conflictDeclaration,
  },
  RecordConsultation: { stage: 'hearing', handle: recordConsultation },
  RecordDecisionNotice: { stage: 'direct', handle: recordNotice },
  RecordDecisionApplication: { stage: 'direct', handle: applyDecision },
  ConfirmDecisionApplication: { stage: 'direct', handle: applyDecision },
  RouteCase: {
    stage: 'routing',
    pinnedByReconsideration: true,
    handoff: ({ appealMerits, admissionId, current }) =>
      appealMerits &&
      current.lifecycle === 'DECIDED' &&
      current.decisionHeadId === admissionId &&
      !current.appealAdmissionDecisionId,
    handle: routeCase,
  },
  LinkCases: { stage: 'direct', handle: linkCases },
  ReferToExternalAuthority: { stage: 'disposition', handle: disposeCase },
  CloseProcedureCase: { stage: 'disposition', handle: disposeCase },
  FreezeCaseRecord: { stage: 'hearing', handle: freezeCaseRecord },
  ConstitutePanel: { stage: 'hearing', handle: panelCommand },
  ReplacePanelMember: { stage: 'hearing', caseOf: recordCase('panels', 'panelId'), handle: panelCommand },
  DraftDecision: { stage: 'hearing', handle: draftDecision },
  OpenDeliberation: { stage: 'hearing', handle: individualOrPanel(openPanelDeliberation) },
  RecordBallot: { stage: 'hearing', handle: panelVote },
  CloseBallot: { stage: 'hearing', handle: panelVote },
  RecordCastingVote: { stage: 'hearing', handle: panelVote },
  IssueDecision: {
    stage: 'hearing',
    caseOf: recordCase('decision-proposals', 'proposalId'),
    handle: individualOrPanel(panelVote),
  },
  VerifyExternalDecision: { stage: 'hearing', pinnedByReconsideration: true, handle: draftDecision },
});

/**
 * Executes a procedure official's command in the caller's transaction and returns its result reference.
 * @param {DeliberationStore} store
 */
export function executeProcedureCommand(store, w, actor, cmd, bytes) {
  validateRecord(/** @type {any} */ (cmd.operation + 'Command'), cmd);
  requireValue(w === cmd.workspaceId, 'NOT_FOUND', 404);
  const { operation: op, payload: x, commandId } = cmd;
  /** @type {ProcedureOperation} */
  const operation = procedureOperations[op];
  requireValue(operation, 'CAPABILITY_UNAVAILABLE', 503);
  if (operation.stage === 'direct') return operation.handle(store, w, actor, cmd, bytes);
  const named = x.caseId ?? x.snapshot?.caseId ?? x.proposal?.caseId;
  const { id, deliberation } = named ? { id: named } : (operation.caseOf ?? deliberationCase)(store, w, x);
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
  const ctx = procedureContext(store, w, actor, id, op, x.policyId);
  const { current } = ctx;
  recordCommand(store, w, id, actor, commandId, bytes);
  if (!operation.declaresConflict)
    requireValue(!unresolvedConflict(store, w, id, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
  requireValue(current.lifecycle !== 'CLOSED', 'CASE_CLOSED');
  /** @type {CaseCommand} */
  const c = {
    w,
    actor,
    cmd,
    x,
    op,
    commandId,
    id,
    ctx,
    deliberation,
    save: (kind, rid, rev, body) => saveRecord(store, w, id, kind, rid, rev, body, actor),
    saveStatus: (status, changes) => saveStatusRecord(store, w, id, status, changes, actor),
    get: (kind, rid) => {
      const row = requireRecord(store, w, kind, rid);
      requireValue(row.caseId === id, 'NOT_FOUND', 404);
      return row.value;
    },
  };
  if (operation.stage === 'disposition') return operation.handle(store, c);
  requireValue(current.lifecycle !== 'REFERRED', 'CASE_REFERRED');
  const handoff = Boolean(operation.handoff?.(ctx));
  requireValue(handoff || meritsReady(store, w, current), 'CASE_ALREADY_DECIDED');
  if (current.reconsideration) requireValue(!operation.pinnedByReconsideration, 'RECONSIDERATION_ROUTE_PINNED');
  if (operation.stage === 'routing') return operation.handle(store, { ...c, handoff });
  requireValue(hearingEligible(ctx), 'CASE_NOT_ADMITTED');
  return operation.handle(store, c);
}
