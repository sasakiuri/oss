// SPDX-License-Identifier: MIT
// @ts-check
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { validateRecord } from '../../wire.mjs';

export function readArchivedIssuedDecision(db, { workspaceId, meetId }, decisionId) {
  const lookup = db.prepare(
    'SELECT case_id,record FROM procedure_records WHERE workspace=? AND kind=? AND id=? ORDER BY version DESC LIMIT 1',
  );
  const issued = lookup.get(workspaceId, 'decisions', decisionId);
  if (!issued) throw new Error('Issued decision unavailable');
  const decision = validateRecord('DecisionRecord', JSON.parse(issued.record));
  const { proposal, authority } = decision;
  const { proposalDigest, ...body } = proposal;
  const recorded = (kind) => {
    const row = lookup.get(workspaceId, kind, decisionId);
    return row?.case_id === issued.case_id ? JSON.parse(row.record) : null;
  };
  const decisionDigest = digest(decision);
  if (
    decision.decisionId !== decisionId ||
    decision.recordOrigin !== 'NATIVE_ISSUANCE' ||
    proposal.caseId !== issued.case_id ||
    proposal.scope.meetId !== meetId ||
    proposal.procedurePolicyId !== authority.policyId ||
    digest(body) !== proposalDigest ||
    recorded('decision-notice-policy')?.decisionDigest !== decisionDigest
  )
    throw new Error('Issued decision does not match its procedure record');
  const head = db
    .prepare(
      "SELECT json_extract(record,'$.decisionHeadId') AS id FROM procedure_case_changes WHERE workspace=? AND case_id=? ORDER BY revision DESC LIMIT 1",
    )
    .get(workspaceId, issued.case_id);
  const status = validateRecord('DecisionStatus', recorded('decision-status'));
  const current = head?.id === decisionId && status.currentHeadId === decisionId && status.reviewStatus === 'CURRENT';
  return { decision, decisionDigest, status, current };
}
