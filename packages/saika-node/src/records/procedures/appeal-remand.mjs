// SPDX-License-Identifier: MIT
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { containsScope } from '../../procedure-validation.mjs';
import { ApiError } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';

function requireRecord(value, code) {
  if (!value) throw new ApiError(409, code);
}

export function filedRemand(db, workspace, caseId) {
  if (!hasTable(db, 'procedure_records')) return null;
  const row = db
    .prepare("SELECT record FROM procedure_records WHERE workspace=? AND kind='appeal-remands' AND id=?")
    .get(workspace, caseId);
  return row ? JSON.parse(row.record) : null;
}

function latest(db, workspace, kind, id) {
  const row = db
    .prepare('SELECT record FROM procedure_records WHERE workspace=? AND kind=? AND id=? ORDER BY version DESC LIMIT 1')
    .get(workspace, kind, id);
  return row ? JSON.parse(row.record) : null;
}

export function releasedRuling(db, workspace, decisionId) {
  const status = latest(db, workspace, 'decision-status', decisionId);
  return (
    status?.currentHeadId === decisionId &&
    status.reviewStatus === 'CURRENT' &&
    !status.stayedEffectIds.length &&
    status.effectStatus === 'APPLIED' &&
    status.noticeState === 'RECIPIENTS_CONFIRMED'
  );
}

export function releasedRemand(db, workspace, order) {
  if (!releasedRuling(db, workspace, order.decisionId)) return false;
  const original = latest(db, workspace, 'decision-status', order.originalDecisionId);
  const head = db
    .prepare(
      "SELECT json_extract(record,'$.decisionHeadId') AS decision FROM procedure_case_changes WHERE workspace=? AND case_id=? ORDER BY revision DESC LIMIT 1",
    )
    .get(workspace, order.originalCaseId);
  return (
    head?.decision === order.originalDecisionId &&
    original?.currentHeadId === order.originalDecisionId &&
    ['CURRENT', 'UNDER_APPEAL'].includes(original.reviewStatus)
  );
}

export function checkRemandReceipt(db, workspace, filing) {
  const order = filedRemand(db, workspace, filing.caseId);
  if (!order && !filing.remandDecisionId) return;
  requireRecord(
    order &&
      order.decisionId === filing.remandDecisionId &&
      order.caseKind === filing.caseKind &&
      isDeepStrictEqual(order.scope, filing.scope),
    'REMAND_FILING_MISMATCH',
  );
  requireRecord(releasedRemand(db, workspace, order), 'REMAND_RELEASE_REQUIRED');
}

export function checkRemandProposal(ctx, proposal, isFrozen) {
  const effect = proposal.effects[0],
    { payload } = effect,
    order = payload.remand,
    { appeal, current } = ctx,
    rule = appeal.remandRule;
  requireRecord(
    appeal.sourceCurrent &&
      rule &&
      proposal.effects.length === 1 &&
      effect.kind === 'SET_APPEAL_DISPOSITION' &&
      payload.disposition === 'REMIT' &&
      order &&
      payload.appealCaseId === current.caseId &&
      payload.targetDecisionId === appeal.review.decisionId &&
      order.rehearingCaseId !== current.caseId &&
      order.rehearingCaseId !== appeal.source.caseId &&
      containsScope(current.scope, order.scope) &&
      order.unresolvedIssues.every((reason) => reason.trim()) &&
      proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, rule.ruleRef)) &&
      isFrozen(order.evidenceDigest),
    'APPEAL_REMAND_BASIS_REQUIRED',
  );
  return order;
}

export function reserveRehearing(db, workspace, ctx, decision, save) {
  const order = decision.proposal.effects[0].payload.remand;
  const { appeal, current } = ctx;
  requireRecord(
    !filedRemand(db, workspace, order.rehearingCaseId) && !filedReceipt(db, workspace, order.rehearingCaseId),
    'REMAND_CASE_ID_IN_USE',
  );
  const excludedPeople = new Set([
    ...(appeal.remandRule.excludeOriginalDecisionMakers ? appeal.original.decidedByPersonIds : []),
    ...(appeal.remandRule.excludeAppealDecisionMakers ? decision.decidedByPersonIds : []),
  ]);
  save('appeal-remands', order.rehearingCaseId, 1, {
    ...order,
    caseKind: appeal.rehearingPolicy.decisionKind,
    policyPin: appeal.rehearingPin,
    decisionId: decision.decisionId,
    appealCaseId: current.caseId,
    originalCaseId: appeal.source.caseId,
    originalDecisionId: appeal.review.decisionId,
    admissionDecisionId: current.appealAdmissionDecisionId,
    excludedPeople: [...excludedPeople].sort(),
  });
}
