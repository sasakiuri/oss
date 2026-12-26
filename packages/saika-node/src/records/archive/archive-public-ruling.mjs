// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on a verified archive snapshot (archive.mjs public-ruling).
import { isDeepStrictEqual } from 'node:util';

import { citesAdoptedRule } from '../../procedure-validation.mjs';
import { resolveIssuedProcedure } from '../../rule-manifest.mjs';

import { readArchivedIssuedDecision } from './archive-issued-decision.mjs';

export function readPublicRuling(db, { workspaceId, meetId }, decisionId) {
  const { decision, status, current } = readArchivedIssuedDecision(db, { workspaceId, meetId }, decisionId);
  const { proposal } = decision;
  if (!proposal.publicExtract) throw new Error('Decision has no verified public extract');
  if (!current || status.stayedEffectIds.length)
    throw new Error('Public extract requires a current decision with no pending review or stay');

  const { manifest, policy, bundle } = resolveIssuedProcedure(db, workspaceId, meetId, decision);
  const rule = policy.publicExtractRule;
  if (
    !rule ||
    !citesAdoptedRule(manifest, policy, rule) ||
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
