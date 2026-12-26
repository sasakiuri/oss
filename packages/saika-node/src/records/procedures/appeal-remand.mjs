// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { containsScope } from '../../procedure-validation.mjs';
import { requireValue } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';
import { filedRemand } from '../cases/remand-orders.mjs';

export function checkRemandProposal(ctx, proposal, isFrozen) {
  const effect = proposal.effects[0],
    { payload } = effect,
    order = payload.remand,
    { appeal, current } = ctx,
    rule = appeal.remandRule;
  requireValue(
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
  requireValue(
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
