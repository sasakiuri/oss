// SPDX-License-Identifier: MIT
// @ts-check
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { validateRecord } from '../../wire.mjs';
import { latestCaseChange, procedureRecord } from '../cases/procedure-records.mjs';

export function readArchivedIssuedDecision(db, { workspaceId, meetId }, decisionId) {
  const issued = procedureRecord(db, workspaceId, 'decisions', decisionId);
  if (!issued) throw new Error('Issued decision unavailable');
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
    throw new Error('Issued decision does not match its procedure record');
  const status = validateRecord('DecisionStatus', recorded('decision-status'));
  const current =
    latestCaseChange(db, workspaceId, issued.caseId)?.decisionHeadId === decisionId &&
    status.currentHeadId === decisionId &&
    status.reviewStatus === 'CURRENT';
  return { decision, decisionDigest, status, current };
}
