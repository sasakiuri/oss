// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The remand orders of appeal rulings: the order a rehearing case is filed under and whether its ruling is released,
// which the case store checks when it receives the rehearing filing.
import { isDeepStrictEqual } from 'node:util';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { requireValue } from '../../wire.mjs';

import { isReleased, latestCaseChange, procedureRecord } from './procedure-records.mjs';

/**
 * @typedef {Extract<import('@sasakiuri/saika-protocol/v3').DecisionEffect, {kind:'SET_APPEAL_DISPOSITION'}>} AppealDisposition
 * @typedef {NonNullable<AppealDisposition['payload']['remand']> & {
 *   caseKind: string, policyPin: import('@sasakiuri/saika-protocol/v3').AuthorityPolicyPin,
 *   decisionId: string, appealCaseId: string, originalCaseId: string, originalDecisionId: string,
 *   admissionDecisionId?: string, excludedPeople: string[]
 * }} FiledRemand
 */
/** @returns {FiledRemand | null} */
export function filedRemand(db, workspace, caseId) {
  if (!hasTable(db, 'procedure_records')) return null;
  return procedureRecord(db, workspace, 'appeal-remands', caseId)?.value ?? null;
}

export function releasedRuling(db, workspace, decisionId) {
  const status = procedureRecord(db, workspace, 'decision-status', decisionId)?.value;
  return !!status && isReleased(status, decisionId);
}

export function releasedRemand(db, workspace, order) {
  if (!releasedRuling(db, workspace, order.decisionId)) return false;
  const original = procedureRecord(db, workspace, 'decision-status', order.originalDecisionId)?.value;
  return (
    latestCaseChange(db, workspace, order.originalCaseId)?.decisionHeadId === order.originalDecisionId &&
    original?.currentHeadId === order.originalDecisionId &&
    ['CURRENT', 'UNDER_APPEAL'].includes(original.reviewStatus)
  );
}

export function checkRemandReceipt(db, workspace, filing) {
  const order = filedRemand(db, workspace, filing.caseId);
  if (!order && !filing.remandDecisionId) return;
  requireValue(
    order &&
      order.decisionId === filing.remandDecisionId &&
      order.caseKind === filing.caseKind &&
      isDeepStrictEqual(order.scope, filing.scope),
    'REMAND_FILING_MISMATCH',
  );
  requireValue(releasedRemand(db, workspace, order), 'REMAND_RELEASE_REQUIRED');
}
