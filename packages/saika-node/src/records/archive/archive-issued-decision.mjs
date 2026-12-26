// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Reads an issued decision on a verified archive snapshot or on the live ledger, for the archive readers and for live
// commands that rely on an issued ruling.
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { RecordIntegrityError, validateRecord } from '../../wire.mjs';
import { isCurrentDecision, latestCaseChange, procedureRecord } from '../cases/procedure-records.mjs';

export function readArchivedIssuedDecision(db, { workspaceId, meetId }, decisionId) {
  const issued = procedureRecord(db, workspaceId, 'decisions', decisionId);
  if (!issued) throw new RecordIntegrityError('Issued decision unavailable');
  const decision = validateRecord('DecisionRecord', issued.value);
  const { proposal, authority } = decision;
  const { proposalDigest, ...body } = proposal;
  const recorded = (kind) => {
    const row = procedureRecord(db, workspaceId, kind, decisionId);
    return row?.caseId === issued.caseId ? row.value : null;
  };
  const decisionDigest = digest(decision);
  if (
    decision.decisionId !== decisionId ||
    decision.recordOrigin !== 'NATIVE_ISSUANCE' ||
    proposal.caseId !== issued.caseId ||
    proposal.scope.meetId !== meetId ||
    proposal.procedurePolicyId !== authority.policyId ||
    digest(body) !== proposalDigest ||
    recorded('decision-notice-policy')?.decisionDigest !== decisionDigest
  )
    throw new RecordIntegrityError('Issued decision does not match its procedure record');
  const status = validateRecord('DecisionStatus', recorded('decision-status'));
  const current =
    latestCaseChange(db, workspaceId, issued.caseId)?.decisionHeadId === decisionId &&
    isCurrentDecision(status, decisionId);
  return { decision, decisionDigest, status, current };
}
