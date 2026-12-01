// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';

export function authorityPayloadDigest(value) {
  const bytes = canonicalizeWireJson(Buffer.from(JSON.stringify(value)));
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

function orderedPolicyPins(pins) {
  return pins.every((pin, index) => index === 0 || pins[index - 1].policyId < pin.policyId);
}

function policyMatchesPin(manifest, policy) {
  const pin = manifest.authorityPolicyPins.find(({ policyId }) => policyId === policy.policyId);
  return Boolean(
    pin &&
    policy.eventRuleManifestId === manifest.manifestId &&
    pin.policyRevision === policy.policyRevision &&
    pin.policyDigest === authorityPayloadDigest(policy),
  );
}

/** Check the entire set of independently resolved, shape-validated policy records against a manifest. */
export function manifestPoliciesMatch(manifest, policies) {
  return (
    orderedPolicyPins(manifest.authorityPolicyPins) &&
    policies.length === manifest.authorityPolicyPins.length &&
    new Set(policies.map(({ policyId }) => policyId)).size === policies.length &&
    policies.every((policy) => policyMatchesPin(manifest, policy))
  );
}

function validBundleReferences(bundle, requireClosure = bundle.activation !== 'UNVERIFIED') {
  const { noticePolicies, deadlinePolicies, appealPolicies, publicationPolicies } = bundle;
  for (const policies of [
    noticePolicies,
    deadlinePolicies,
    appealPolicies,
    publicationPolicies,
    bundle.feePolicies ?? [],
    bundle.reportPolicies ?? [],
  ]) {
    if (new Set(policies.map((policy) => policy.policyId)).size !== policies.length) return false;
  }
  if (!requireClosure) return true;
  const deadlines = new Set(deadlinePolicies.map((policy) => policy.policyId));
  return [...noticePolicies, ...appealPolicies, ...(bundle.reportPolicies ?? [])].every(
    ({ deadlinePolicyId }) => deadlinePolicyId === null || deadlines.has(deadlinePolicyId),
  );
}

export const procedureInvariants = {
  EventRuleManifest: (manifest) => orderedPolicyPins(manifest.authorityPolicyPins),
  ProcedureBundle: validBundleReferences,
  NoticePolicy: (policy) => policy.purpose !== 'INFORMATION' || policy.deadlinePolicyId === null,
  NoticeRecord: (notice) => notice.purpose !== 'INFORMATION' || notice.legalTriggerPolicyId === null,
  RecordDecisionNoticeCommand: ({ payload }) => payload.notice.purpose !== 'OFFICIAL_POSTING',
  RecordOfficialPostingCommand: ({ payload }) => payload.notice.purpose === 'OFFICIAL_POSTING',
};

/** Check the references between previously validated records from the event's adopted procedure. */
export function decisionPoliciesMatch(proposal, authorityPolicy, bundle, manifest) {
  const contextualAdoption =
    manifest.activation === 'VERIFIED_FOR_EVENT' &&
    bundle.activation === 'UNVERIFIED' &&
    authorityPolicy.activation === 'UNVERIFIED' &&
    bundle.bundleDigest === manifest.procedureBundleDigest;
  return (
    orderedPolicyPins(manifest.authorityPolicyPins) &&
    proposal.ruleManifestDigest === authorityPayloadDigest(manifest) &&
    policyMatchesPin(manifest, authorityPolicy) &&
    (contextualAdoption || bundle.activation !== 'UNVERIFIED') &&
    authorityPolicy.activation === bundle.activation &&
    validBundleReferences(bundle, true) &&
    proposal.procedurePolicyId === authorityPolicy.policyId &&
    proposal.noticePolicyId === authorityPolicy.noticePolicyId &&
    proposal.appealPolicyId === authorityPolicy.appealPolicyId &&
    bundle.noticePolicies.some(({ policyId }) => policyId === proposal.noticePolicyId) &&
    bundle.appealPolicies.some(({ policyId }) => policyId === proposal.appealPolicyId)
  );
}

const officialPurposes = new Map([
  ['IssuePreliminaryResults', 'PRELIMINARY_RESULTS'],
  ['CertifyFinalResults', 'FINAL_RESULTS'],
  ['RecordFinalsDeclaration', 'FINALS_DECLARATION'],
]);

/** Match the stored, immutable candidate to the official operation that will use it. */
export function candidateMatchesPublication(command, candidate) {
  const purpose = officialPurposes.get(command.operation);
  return (
    purpose !== undefined &&
    candidate.publicationPurpose === purpose &&
    candidate.candidateId === command.payload.candidateId &&
    candidate.candidateDigest === command.payload.candidateDigest &&
    candidate.workspaceId === command.workspaceId
  );
}
