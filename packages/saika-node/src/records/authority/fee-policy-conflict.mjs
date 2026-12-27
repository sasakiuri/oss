// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest, containsScope, isAdoptedRuleRef } from '../../procedure-validation.mjs';
import { ApiError } from '../../wire.mjs';
import { elapsedAtLeast } from '../cases/utc-instant.mjs';

import { historicalMandate } from './delegations.mjs';

export function checkFeeResolutions(db, workspace, manifest, bundle, attestations, now) {
  const resolutions = bundle.feeConflictResolutions ?? [];
  if (!resolutions.length) return;
  const schedules = new Map((bundle.feePolicies ?? []).map((fee) => [digest(fee), fee]));
  const historical = db
    .prepare(
      `
    SELECT DISTINCT r.value AS record FROM authority_registry m
    JOIN authority_registry b ON b.workspace=m.workspace AND b.meet=m.meet AND b.kind='procedure-bundles'
      AND json_extract(b.record,'$.bundleDigest')=json_extract(m.record,'$.procedureBundleDigest')
    JOIN json_each(b.record,'$.feeConflictResolutions') r
    WHERE m.workspace=? AND m.meet=? AND m.kind='rules' AND json_extract(r.value,'$.resolutionId') IN (SELECT value FROM json_each(?))
  `,
    )
    .all(workspace, manifest.scope.meetId, JSON.stringify(resolutions.map((r) => r.resolutionId)));
  const previous = new Map(
    historical.map((row) => {
      const record = JSON.parse(row.record);
      return [record.resolutionId, record];
    }),
  );
  const ids = new Set();
  for (const resolution of resolutions) {
    const { resolutionId, scope, authorityRule, decisionEvidence } = resolution;
    const contenders = resolution.competingPolicyDigests.map((key) => schedules.get(key));
    const winner = contenders.find((fee) => fee?.policyId === resolution.selectedPolicyId);
    if (
      ids.has(resolutionId) ||
      !winner ||
      !resolution.reason.trim() ||
      !containsScope(manifest.scope, scope) ||
      !isAdoptedRuleRef(manifest, authorityRule) ||
      !contenders.every(
        (fee) =>
          fee &&
          fee.caseKind === winner.caseKind &&
          fee.currency === winner.currency &&
          containsScope(fee.scope, scope) &&
          fee.ruleRefs.every((ref) => isAdoptedRuleRef(manifest, ref)),
      )
    )
      throw new ApiError(409, 'FEE_RESOLUTION_BASIS_MISMATCH');
    if (previous.has(resolutionId) && !isDeepStrictEqual(previous.get(resolutionId), resolution))
      throw new ApiError(409, 'FEE_RESOLUTION_ID_CONFLICT');
    ids.add(resolutionId);
    const { decidedAt } = resolution;
    if (!elapsedAtLeast(decidedAt, new Date(now).toISOString())) throw new ApiError(409, 'FEE_RESOLUTION_NOT_ISSUED');
    const app = historicalMandate(db, workspace, scope, resolution, decidedAt, decidedAt);
    if (app.personId !== resolution.personId || !app.eligibleFunctions.includes('ResolveFeePolicyConflict'))
      throw new ApiError(403, 'FEE_RESOLUTION_AUTHORITY_REQUIRED');
    const decisionDigest = digest(resolution);
    if (
      !['SIGNED_MINUTES', 'EXTERNAL_DECISION'].includes(decisionEvidence.kind) ||
      !attestations.some(
        (a) =>
          a.feeResolutionDigests?.includes(decisionDigest) &&
          a.evidenceRefs.some((e) => e.digest === decisionEvidence.digest && e.kind === decisionEvidence.kind),
      )
    )
      throw new ApiError(403, 'FEE_RESOLUTION_ATTESTATION_REQUIRED');
  }
}

export function chooseFeePolicy(matches, filingScope, policyId) {
  if (matches.length <= 1) {
    if (!matches.length || matches[0].fee.policyId !== policyId) throw new ApiError(409, 'FEE_POLICY_UNAVAILABLE');
    return matches[0];
  }
  const { manifest, bundle } = matches[0];
  const contenders = new Set(matches.map(({ fee }) => digest(fee)));
  const sameEdition = matches.every(
    (m) => m.manifest.manifestId === manifest.manifestId && m.manifest.revision === manifest.revision,
  );
  const rulings = sameEdition
    ? (bundle.feeConflictResolutions ?? []).filter(
        (r) =>
          containsScope(r.scope, filingScope) &&
          r.competingPolicyDigests.length === contenders.size &&
          r.competingPolicyDigests.every((key) => contenders.has(key)),
      )
    : [];
  if (rulings.length !== 1) {
    const firstIds = matches
      .slice(0, 8)
      .map(({ fee }) => fee.policyId)
      .join(', ');
    throw new ApiError(
      409,
      'FEE_POLICY_CONFLICT',
      `Overlapping fee schedules (${matches.length}): ${firstIds}. A verified resolution is required for this filing.`,
    );
  }
  const ruling = rulings[0];
  const selected = matches.find(({ fee }) => fee.policyId === ruling.selectedPolicyId);
  if (!selected || selected.fee.policyId !== policyId) throw new ApiError(409, 'FEE_RESOLUTION_POLICY_MISMATCH');
  return { ...selected, resolutionId: ruling.resolutionId };
}
