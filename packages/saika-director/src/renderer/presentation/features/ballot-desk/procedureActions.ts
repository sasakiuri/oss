// SPDX-License-Identifier: Apache-2.0
import type { BallotSession } from '@/shared/ipc/contracts/ballotDesk.contract';
import {
  procedureAction,
  type ProcedureRequest,
  type ProcedureView,
} from '@/shared/ipc/contracts/caseProcedure.schema';

import { readEvidenceRefs } from '../shared/desk/receiptEvidence';

export type ProcedureOperation = ProcedureRequest['action']['operation'];
export type ProcedureAction = ProcedureRequest['action'];

/** A checked operation that waits for the official's confirmation, with the cases it links. */
export interface ProcedureReview {
  readonly context: BallotSession['context'];
  readonly request: ProcedureRequest;
  readonly cases: ProcedureView[];
}

/** Reads a field of the operation form as trimmed text; a missing field reads as ''. */
export type ProcedureFields = (name: string) => string;

/** The fields of a submitted operation form. */
export function formFields(data: FormData): ProcedureFields {
  return (name) => String(data.get(name) ?? '').trim();
}

const operationNames: Record<ProcedureOperation, string> = {
  RouteCase: 'Select referral procedure',
  LinkCases: 'Link cases',
  ReferToExternalAuthority: 'Record external referral',
  CloseProcedureCase: 'Close with handover',
};

const closureNames = {
  RESOLVED: 'Close resolved case',
  WITHDRAWAL_ACCEPTED: 'Close after accepted withdrawal',
  INADMISSIBLE: 'Close inadmissible appeal',
};

/** The closure that the issued decision offers, or null when the case closes with a handover. */
export function offeredDecisionClosure(actions: ProcedureView['deskActions']) {
  if (actions.acceptedWithdrawal) return 'WITHDRAWAL_ACCEPTED';
  if (actions.canCloseInadmissible) return 'INADMISSIBLE';
  if (actions.canCloseResolved) return 'RESOLVED';
  return null;
}

/** The operations the desk offers for the case, in the order the desk shows them. */
export function availableOperations(record: ProcedureView): ProcedureOperation[] {
  const actions = record.deskActions;
  const operations: ProcedureOperation[] = [];
  if (actions.routePolicyIds.length) operations.push('RouteCase');
  if (actions.canLink) operations.push('LinkCases');
  if (actions.referralAuthorities.length) operations.push('ReferToExternalAuthority');
  if (actions.canCloseHandover || offeredDecisionClosure(actions)) operations.push('CloseProcedureCase');
  return operations;
}

/** The name of an operation for this case. */
export function procedureActionName(record: ProcedureView, operation: ProcedureOperation): string {
  const actions = record.deskActions;
  const decisionClosure = offeredDecisionClosure(actions);
  if (operation === 'CloseProcedureCase' && decisionClosure) return closureNames[decisionClosure];
  if (operation === 'RouteCase') {
    if (record.caseKind === 'APPEAL')
      return actions.appealMeritsHandoff
        ? 'Route admitted appeal for hearing'
        : 'Route appeal for admissibility review';
    if (actions.hearingPolicies?.length)
      return record.lifecycle === 'ROUTED' ? 'Review admissibility' : 'Route case for hearing';
  }
  return operationNames[operation];
}

/**
 * The route to the selected procedure. An admitted appeal goes to its merits authority as admissible; a hearing
 * procedure takes the official's admissibility finding. The policy edition is pinned when the desk lists it.
 */
export function routeCasePayload(record: ProcedureView, field: ProcedureFields) {
  const policyId = field('policy');
  const hearing = record.deskActions.hearingPolicies?.find((p) => p.policyId === policyId);
  const handoff = record.deskActions.appealMeritsHandoff;
  const merits = handoff?.policyId === policyId ? handoff : undefined;
  const policy = merits ?? hearing ?? record.deskActions.externalProcedures?.find((p) => p.policyId === policyId);
  return {
    caseId: record.caseId,
    expectedCaseRevision: record.caseRevision,
    policyId,
    admissibility: merits || (hearing && field('admission') === 'ADMISSIBLE') ? 'ADMISSIBLE' : 'UNDECIDED',
    ...(policy && { policyPin: policy.policyPin }),
    bodyId: null,
    routeReason: field('reason'),
  };
}

/** The case and the related case IDs, separated by spaces, commas or lines. */
export function linkCasesPayload(record: ProcedureView, field: ProcedureFields) {
  return {
    caseIds: [
      record.caseId,
      ...field('others')
        .split(/[\s,]+/)
        .filter(Boolean),
    ],
    relation: field('relation'),
    reason: field('reason'),
  };
}

/** A referral of the case's scope to the receiving authority. Throws when an evidence line is not a kind and digest. */
export function externalReferralPayload(record: ProcedureView, field: ProcedureFields) {
  return {
    caseId: record.caseId,
    expectedCaseRevision: record.caseRevision,
    authorityName: field('authority'),
    affectedScope: record.scope,
    reason: field('reason'),
    evidenceRefs: readEvidenceRefs(field('materials')),
  };
}

/**
 * The closure of the case: the closure that the issued decision offers, else the official's choice. A case that
 * closes with a handover names the receiving person and lists its obligations and evidence. Throws when an evidence
 * line is not a kind and digest.
 */
export function closeCasePayload(record: ProcedureView, field: ProcedureFields) {
  const actions = record.deskActions;
  const lines = (name: string) =>
    field(name)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  return {
    caseId: record.caseId,
    expectedCaseRevision: record.caseRevision,
    decisionId: record.decisionHeadId,
    closure: offeredDecisionClosure(actions) ?? field('closure'),
    reason: field('reason'),
    noticeIds: actions.noticeIds,
    applicationBarrierId: actions.applicationBarrierId,
    ...(actions.canCloseHandover && {
      handover: {
        referralId: record.referral?.referralId,
        responsiblePersonId: field('person'),
        nextAction: field('nextAction'),
        outstandingObligations: lines('outstanding'),
        acceptanceEvidence: readEvidenceRefs(field('acceptance')),
        notificationEvidence: readEvidenceRefs(field('notification')),
      },
    }),
  };
}

const payloads = {
  RouteCase: routeCasePayload,
  LinkCases: linkCasesPayload,
  ReferToExternalAuthority: externalReferralPayload,
  CloseProcedureCase: closeCasePayload,
} satisfies Record<ProcedureOperation, (record: ProcedureView, field: ProcedureFields) => unknown>;

/**
 * The operation the official entered, checked against the desk's command schema. Throws an error that names the
 * first invalid field, or that a case to link is listed twice.
 */
export function readProcedureAction(
  record: ProcedureView,
  operation: ProcedureOperation,
  field: ProcedureFields,
): ProcedureAction {
  const action = procedureAction.safeParse({ operation, payload: payloads[operation](record, field) });
  if (!action.success) throw new Error('Check ' + action.error.issues[0]?.path.join('.') + '.');
  if (action.data.operation === 'LinkCases') {
    const { caseIds } = action.data.payload;
    if (new Set(caseIds).size !== caseIds.length) throw new Error('Enter each case ID only once.');
  }
  return action.data;
}

/**
 * The referral record to save, read from the current case. Null when the case no longer has the shown referral or
 * the referral has no evidence list.
 */
export function referralCopy(shown: ProcedureView, current: ProcedureView) {
  const referral = current.referral;
  if (!referral?.evidenceRefs || referral.referralId !== shown.referral?.referralId) return null;
  return {
    caseId: current.caseId,
    receiptNumber: current.receiptNumber,
    referralId: referral.referralId,
    authorityName: referral.authorityName,
    reason: referral.reason,
    referredAt: referral.referredAt,
    caseRevision: referral.caseRevision,
    evidenceRefs: referral.evidenceRefs,
  };
}
