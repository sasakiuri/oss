// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { requireAppointment } from '../../authority-registry.mjs';
import { ApiError, requireValue } from '../../wire.mjs';

import { copyCorrectionAuthority, noticeContext } from './decision-notices.mjs';
import { requireRecord } from './procedure-case.mjs';
import { mandated } from './procedure-mandates.mjs';

/**
 * @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore
 * @typedef {import('./procedure-context.mjs').ProcedureContext} ProcedureContext
 * @typedef {import('@sasakiuri/saika-protocol/v3').ExternalDecisionVerification} Verification
 * @typedef {import('@sasakiuri/saika-protocol/v3').SealedBallotCut} SealedBallotCut
 * @typedef {{kind: 'decisions', value: import('@sasakiuri/saika-protocol/v3').DecisionRecord}} DecisionRead
 */

/**
 * A notice mandate can allow access before checking the procedure's ordinary reading roles.
 * @param {DeliberationStore} store
 * @param {ProcedureContext['current']} current
 */
export function canReadByNotice(store, w, actor, caseId, current, decisionId) {
  const context = noticeContext(store, w, actor, caseId, decisionId);
  return (
    context.recorders.length > 0 ||
    context.canReview ||
    copyCorrectionAuthority(store, w, actor, current, context.decision).mandates.length > 0
  );
}

/**
 * A notice recorder may read the ruling. The audit itself requires review authority or the original verifier's appointment.
 * @param {DeliberationStore} store
 * @param {{caseId: string} & (DecisionRead | {kind: 'external-verifications', value: Verification})} record
 */
export function readVerifiedRecord(store, w, actor, record) {
  const { kind, value, caseId } = record;
  const audit =
    kind === 'external-verifications'
      ? record
      : requireRecord(store, w, 'external-verifications', value.authority.externalVerificationId);
  requireValue(audit.caseId === caseId, 'NOT_FOUND', 404);
  /** @type {Verification} */
  const verification = audit.value;
  const { current, canReview, recorders } = noticeContext(store, w, actor, caseId, verification.decisionId);
  if (canReview || (kind === 'decisions' && recorders.length)) return value;
  requireValue(
    verification.verifiedByPersonId === actor.personId && verification.verifiedByPrincipalId === actor.principalId,
    'MANDATE_REQUIRED',
    403,
  );
  const pin = verification.review.verifierAppointment;
  requireAppointment(
    store.db,
    { ...actor, appointmentId: pin.appointmentId, appointmentGeneration: pin.generation },
    current.scope,
    'VerifyExternalDecision',
    store.clock(),
    'MANDATE_REQUIRED',
  );
  return value;
}

/**
 * Only an auditor may see the full cut or its decision through this route.
 * The official who closed the ballot can still verify the sorted list of ballot IDs.
 * @param {DeliberationStore} store
 * @param {ProcedureContext} context
 * @param {DecisionRead | {kind: 'ballot-cuts', value: SealedBallotCut}} record
 */
export function readBallotRecord(store, w, actor, context, record) {
  const { current, policy } = context;
  const { kind, value } = record;
  if (kind === 'decisions' && !value.authority.ballotCutId) throw new ApiError(403, 'MANDATE_REQUIRED');
  /** @type {SealedBallotCut} */
  const seal =
    kind === 'ballot-cuts' ? value : requireRecord(store, w, 'ballot-cuts', value.authority.ballotCutId).value;
  /** @type {import('@sasakiuri/saika-protocol/v3').PanelSnapshot} */
  const panel = requireRecord(store, w, 'panels', seal.panelId, BigInt(seal.panelRevision)).value;
  const allowed = (op) => mandated(store, w, actor.personId, current.scope, policy, op);
  if (allowed('IssueDecision') || (panel.chairPersonId === actor.personId && allowed('RecordCastingVote')))
    return value;
  requireValue(
    kind === 'ballot-cuts' && seal.closedByPersonId === actor.personId && allowed('CloseBallot'),
    'MANDATE_REQUIRED',
    403,
  );
  const { ballots, outstandingPersonIds: _persons, outstandingReason: _reason, ...summary } = seal;
  return { ...summary, closedBallotIds: ballots.map((ballot) => ballot.ballotId).sort() };
}
