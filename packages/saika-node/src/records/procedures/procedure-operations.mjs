// SPDX-License-Identifier: Apache-2.0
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
 * @typedef {import('@sasakiuri/saika-protocol/v3').Command} Command
 * @typedef {Command['operation']} Operation
 * @typedef {object} CheckedCase The case and its services after the shared checks.
 * @property {string} w The workspace.
 * @property {any} actor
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
 * @template {Operation} K
 * @typedef {Extract<Command,{operation:K}>} CommandFor
 */
/**
 * @template {Operation} K
 * @typedef {K extends Operation ? CheckedCase & {op:K,cmd:CommandFor<K>,x:CommandFor<K>['payload']} : never} CaseCommand
 */
/**
 * @template {Operation} K
 * @typedef {DirectOperation<K> | CaseOperation<K>} ProcedureOperation
 */
/**
 * @template {Operation} K
 * @typedef {object} DirectOperation
 * @property {'direct'} stage
 * @property {(store: DeliberationStore, w:string, actor:any, cmd:CommandFor<K>, bytes:Buffer)=>any} handle
 */
/**
 * @template {Operation} K
 * @typedef {object} CaseOperation
 * @property {'disposition' | 'routing' | 'hearing'} stage Receives a CaseCommand after the shared checks:
 *   `disposition` on an open or decided case, `routing` also once the case is not referred and is ready for a
 *   ruling, `hearing` also once the case is admitted for a hearing.
 * @property {(store: DeliberationStore, w: string, x:CommandFor<K>['payload']) => { id: string, deliberation?: any }} [caseOf] The case
 *   of a payload without a case ID. Default: the deliberation named by its ballot or proposal.
 * @property {boolean} [declaresConflict] The command may be filed by an official with an unresolved conflict.
 * @property {boolean} [pinnedByReconsideration] Unavailable while the case is reopened for reconsideration.
 * @property {(ctx: ProcedureContext) => boolean} [handoff] Whether the command hands an admitted appeal to its merits authority.
 * @property {(store: DeliberationStore,c:CaseCommand<K>)=>any} handle
 */

/**
 * The case of the `kind` record that the payload's `field` names.
 * @param {string} kind
 * @template {'declarationId'|'panelId'|'proposalId'} F
 * @param {F} field
 * @returns {(store: DeliberationStore,w:string,x: Record<F,string>)=>{id:string}}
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
 * @param {DeliberationStore} store
 * @param {CaseCommand<'OpenDeliberation'|'IssueDecision'>} c
 */
function openOrIssue(store, c) {
  if (c.ctx.policy.method === 'INDIVIDUAL') return individualDecision(store, c);
  return c.op === 'OpenDeliberation' ? openPanelDeliberation(store, c) : panelVote(store, c);
}

/**
 * The operations of a procedure official, in the order of the roles registry.
 * @satisfies {{[K in Operation]?:ProcedureOperation<K>}}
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
  OpenDeliberation: { stage: 'hearing', handle: openOrIssue },
  RecordBallot: { stage: 'hearing', handle: panelVote },
  CloseBallot: { stage: 'hearing', handle: panelVote },
  RecordCastingVote: { stage: 'hearing', handle: panelVote },
  IssueDecision: {
    stage: 'hearing',
    caseOf: recordCase('decision-proposals', 'proposalId'),
    handle: openOrIssue,
  },
  VerifyExternalDecision: { stage: 'hearing', pinnedByReconsideration: true, handle: draftDecision },
});

/**
 * @template T
 * @typedef {T extends unknown ? keyof T : never} PayloadKeys
 */
/**
 * @template T
 * @typedef {{[K in PayloadKeys<T>]?: T extends Record<K,infer V>?V:never}} AddressFields
 */
/**
 * @typedef {keyof typeof procedureOperations} ProcedureName
 * @typedef {AddressFields<ProcedureCommand['payload']>} CaseAddress
 * @typedef {CommandFor<ProcedureName>} ProcedureCommand
 */
/**
 * Executes a procedure official's command in the caller's transaction and returns its result reference.
 * @param {DeliberationStore} store
 * @param {ProcedureCommand} cmd
 */
export function executeProcedureCommand(store, w, actor, cmd, bytes) {
  validateRecord(/** @type {any} */ (cmd.operation + 'Command'), cmd);
  requireValue(w === cmd.workspaceId, 'NOT_FOUND', 404);
  const { operation: op, payload: x, commandId } = cmd;
  const operation = /** @type {ProcedureOperation<ProcedureName>} */ (procedureOperations[op]);
  requireValue(operation, 'CAPABILITY_UNAVAILABLE', 503);
  if (operation.stage === 'direct') return operation.handle(store, w, actor, cmd, bytes);
  // Read only the addressing fields a given payload supplies. The handler still receives its exact payload.
  const address = /** @type {CaseAddress} */ (x);
  const named = address.caseId ?? address.snapshot?.caseId ?? address.proposal?.caseId;
  const { id, deliberation } = named ? { id: named } : (operation.caseOf ?? deliberationCase)(store, w, x);
  requireValue(
    [
      id,
      address.panelId,
      address.proposalId,
      address.proposedDecisionId,
      address.externalRecordId,
      address.declarationId,
      address.snapshot?.panelId,
      address.proposal?.proposalId,
      address.ballot?.panelId,
      address.castingVote?.panelId,
    ].includes(cmd.targetId),
    'COMMAND_TARGET_MISMATCH',
    422,
  );
  const ctx = procedureContext(store, w, actor, id, op, address.policyId);
  const { current } = ctx;
  recordCommand(store, w, id, actor, commandId, bytes);
  if (!operation.declaresConflict)
    requireValue(!unresolvedConflict(store, w, id, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
  requireValue(current.lifecycle !== 'CLOSED', 'CASE_CLOSED');
  // The registry checks each handler against its operation. The dynamic lookup
  // loses the correlation, but all three fields come from the same validated command.
  const c = /** @type {CaseCommand<ProcedureName>} */ ({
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
  });
  if (operation.stage === 'disposition') return operation.handle(store, c);
  requireValue(current.lifecycle !== 'REFERRED', 'CASE_REFERRED');
  const handoff = Boolean(operation.handoff?.(ctx));
  requireValue(handoff || meritsReady(store, w, current), 'CASE_ALREADY_DECIDED');
  if (current.reconsideration) requireValue(!operation.pinnedByReconsideration, 'RECONSIDERATION_ROUTE_PINNED');
  if (operation.stage === 'routing') return operation.handle(store, { ...c, handoff });
  requireValue(hearingEligible(ctx), 'CASE_NOT_ADMITTED');
  return operation.handle(store, c);
}
