// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isApplied, isUnstayed } from '../cases/procedure-records.mjs';

import { applicationConfirmed, canCloseDecidedCase, decisionClosure, hasPendingReview } from './case-disposition.mjs';

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').CaseDeskActions} CaseDeskActions
 * @typedef {import('./procedure-context.mjs').ProcedureContext} ProcedureContext
 * @typedef {import('./procedure-operations.mjs').ProcedureName} ProcedureName
 * @typedef {import('../results/venue-results.mjs').VenueResults} VenueResults
 * @typedef {import('@sasakiuri/saika-protocol/v3').ApplicationReceipt['status']} ReceiptStatus
 * @typedef {object} DeskOutbox The fields the desk reads from a decision's application record.
 * @property {string} applicationState
 * @property {string[]} [applicationReceiptIds]
 * @property {NonNullable<ReturnType<VenueResults['decisionInputs']>>} [entryInputs]
 * @property {Record<string, {status: ReceiptStatus, resultRevisionId: string | null, submissionId: string}>} [entryReceipts]
 * @typedef {Pick<ProcedureContext, 'current' | 'policy' | 'bundle' | 'appeal'> & DecisionSources} RoutedDesk
 * @typedef {object} DecisionSources
 * @property {import('@sasakiuri/saika-protocol/v3').DecisionRecord | null} decision
 * @property {import('@sasakiuri/saika-protocol/v3').DecisionStatus | null} status
 * @property {(operation: ProcedureName) => boolean} can
 * @property {() => import('@sasakiuri/saika-protocol/v3').DecisionRecord} readDecision
 * @property {() => DeskOutbox} readOutbox
 * @property {(decisionId: string) => boolean} hasOpenAppeal
 * @property {Pick<VenueResults, 'matchesEntry'> | undefined} venueResults
 */

/**
 * Actions added to a writable case after ReadCase. Read the outbox only for the applicable mandate.
 * @param {RoutedDesk} desk
 * @returns {Partial<CaseDeskActions>}
 */
export function routedCaseActions(desk) {
  const { current, status, can } = desk;
  const decisionId = current.decisionHeadId;
  const applied = !!status && isApplied(status);
  /** @type {Partial<CaseDeskActions>} */
  const actions = {};
  if (decisionId && (can('ConfirmDecisionApplication') || can('IssueDecision'))) {
    const outbox = desk.readOutbox();
    if (outbox.entryInputs) actions.entryApplicationReview = entryReview(desk, outbox);
  }

  actions.canLink = can('LinkCases') && (!decisionId || applied);
  if (!desk.appeal && can('ReferToExternalAuthority')) {
    actions.referralAuthorities = referralAuthorities(desk, applied);
  }

  if (can('CloseProcedureCase') && applied && current.lifecycle === 'DECIDED') {
    Object.assign(actions, closureActions(desk));
  }
  if (
    can('CloseProcedureCase') &&
    current.lifecycle === 'REFERRED' &&
    current.referral?.caseRevision === current.caseRevision
  ) {
    Object.assign(actions, handoverActions(desk));
  }
  return actions;
}

/**
 * @param {RoutedDesk} desk
 * @param {DeskOutbox} outbox
 */
function entryReview({ status, venueResults }, outbox) {
  const changedEntryIds = outbox.entryInputs
    .filter((input) => {
      const receipt = outbox.entryReceipts[input.effectId];
      return (
        receipt?.status === 'APPLIED' &&
        !venueResults.matchesEntry(input, receipt.resultRevisionId, receipt.submissionId)
      );
    })
    .map((input) => input.entryId);
  return { pendingEntryIds: status.pendingTargetIds, changedEntryIds };
}

/** @param {RoutedDesk} desk */
function referralAuthorities({ current, policy, status, readDecision }, applied) {
  const decisionId = current.decisionHeadId;
  if (!decisionId && policy.method === 'EXTERNAL_RECORD_ONLY' && !policy.requiredConsultationRoles.length) {
    return policy.referralAuthorities ?? [];
  }
  if (!applied || status.reviewStatus !== 'CURRENT' || !isUnstayed(status)) return [];
  const effects = readDecision().proposal.effects;
  return effects.length === 1 && effects[0].kind === 'REFERRAL_ONLY' ? [effects[0].payload.externalAuthorityName] : [];
}

/**
 * @param {RoutedDesk} desk
 * @returns {Partial<CaseDeskActions>}
 */
function closureActions({ current, decision, status, readDecision, readOutbox, bundle, hasOpenAppeal, venueResults }) {
  const decisionId = current.decisionHeadId;
  if (
    !canCloseDecidedCase({
      venueResults,
      current,
      status,
      decision: readDecision(),
      outbox: readOutbox(),
      bundle,
      hasOpenAppeal,
    })
  )
    return {};
  const { payload } = decision.proposal.effects[0];
  const withdrawal = 'acceptedWithdrawal' in payload && payload.acceptedWithdrawal;
  const reason = withdrawal
    ? { acceptedWithdrawal: withdrawal }
    : decisionClosure(decision) === 'INADMISSIBLE'
      ? { canCloseInadmissible: true }
      : { canCloseResolved: true };
  return { ...reason, applicationBarrierId: decisionId, noticeIds: status.noticeIds };
}

/**
 * @param {RoutedDesk} desk
 * @returns {Partial<CaseDeskActions>}
 */
function handoverActions({ current, policy, decision, status, readOutbox, bundle, hasOpenAppeal }) {
  const decisionId = current.decisionHeadId;
  if (!decisionId) {
    return policy.method === 'EXTERNAL_RECORD_ONLY' && current.admissibility === 'UNDECIDED'
      ? { canCloseHandover: true, canCloseAfterReferral: true }
      : {};
  }
  const outbox = readOutbox();
  if (!applicationConfirmed(decisionId, status, outbox) || outbox.applicationReceiptIds?.length !== 1) return {};
  return {
    canCloseHandover: true,
    canCloseAfterReferral: !hasPendingReview(decision, status, bundle, hasOpenAppeal),
    noticeIds: status.noticeIds,
    applicationBarrierId: outbox.applicationReceiptIds[0],
  };
}
