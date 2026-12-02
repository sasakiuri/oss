// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { authorityPayloadDigest as digest, isAdoptedRuleRef } from './procedure-validation.mjs';
import { resolveIssuedProcedure } from './rule-manifest.mjs';
import { validateRecord } from './wire.mjs';

export function readPublicRuling(db, { workspaceId, meetId }, decisionId) {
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
  if (
    decision.decisionId !== decisionId ||
    decision.recordOrigin !== 'NATIVE_ISSUANCE' ||
    !proposal.publicExtract ||
    proposal.caseId !== issued.case_id ||
    proposal.scope.meetId !== meetId ||
    proposal.procedurePolicyId !== authority.policyId ||
    digest(body) !== proposalDigest ||
    recorded('decision-notice-policy')?.decisionDigest !== digest(decision)
  )
    throw new Error('Decision has no verified public extract');
  const head = db
    .prepare(
      "SELECT json_extract(record,'$.decisionHeadId') AS id FROM procedure_case_changes WHERE workspace=? AND case_id=? ORDER BY revision DESC LIMIT 1",
    )
    .get(workspaceId, issued.case_id);
  const status = recorded('decision-status');
  if (
    head?.id !== decisionId ||
    status?.currentHeadId !== decisionId ||
    status.reviewStatus !== 'CURRENT' ||
    status.stayedEffectIds.length
  )
    throw new Error('Public extract requires a current decision with no pending review or stay');

  const { manifest, policy, bundle } = resolveIssuedProcedure(db, workspaceId, meetId, decision);
  const rule = policy.publicExtractRule;
  if (
    !rule ||
    !isAdoptedRuleRef(manifest, rule) ||
    !policy.ruleRefs.some((ref) => isDeepStrictEqual(ref, rule)) ||
    !proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, rule))
  )
    throw new Error('Public extract is not authorized by the issued procedure');
  const remedy = bundle.appealPolicies.find((item) => item.policyId === proposal.appealPolicyId);
  if (!remedy || remedy.policyId !== policy.appealPolicyId) throw new Error('Issued review procedure unavailable');
  const deadline = bundle.deadlinePolicies.find((item) => item.policyId === remedy.deadlinePolicyId);
  if (remedy.deadlinePolicyId && !deadline) throw new Error('Issued review deadline unavailable');
  const { reference, outcome, reasons, reviewInstructions } = proposal.publicExtract;
  return {
    reference,
    outcome,
    reasons,
    reviewInstructions,
    disclosureRule: { edition: rule.edition, clause: rule.clause },
    review: {
      ordinaryAppealAllowed: remedy.ordinaryAppealAllowed,
      standing: remedy.standing,
      deadline: deadline
        ? {
            trigger: deadline.trigger,
            durationSeconds: deadline.durationSeconds,
            boundary: deadline.boundary,
            fixedAt: deadline.fixedAt,
          }
        : null,
    },
  };
}
