// SPDX-License-Identifier: MIT
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { matchesSourceTime, resolveSourceTime } from '@sasakiuri/saika-protocol/v3/source-time';
import { wireDigest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

// The frozen decoder and engine modules import the wire digest from here under this name.
export const authorityPayloadDigest = wireDigest;

export function receiptScopeKey(scope) {
  return authorityPayloadDigest({
    ...scope,
    ...Object.fromEntries(
      ['eventIds', 'cellIds', 'roundIds', 'attemptIds'].map((key) => [key, [...scope[key]].sort()]),
    ),
  });
}

// Each dimension can rule out overlap only when both records restrict it.
export function scopesOverlap(a, b) {
  const disjoint = (left, right) => left.length && right.length && !left.some((id) => right.includes(id));
  return (
    a.meetId === b.meetId &&
    !disjoint(a.cellIds, b.cellIds) &&
    !(a.coverage !== 'MEET' && b.coverage !== 'MEET' && disjoint(a.eventIds, b.eventIds)) &&
    !(a.coverage === 'ROUNDS' && b.coverage === 'ROUNDS' && disjoint(a.roundIds, b.roundIds)) &&
    !(a.coverage === 'TARGETS' && b.coverage === 'TARGETS' && disjoint(a.attemptIds, b.attemptIds))
  );
}

export function containsScope(parent, child) {
  const contains = (source, values) => values.length > 0 && values.every((id) => source.includes(id));
  if (parent.meetId !== child.meetId || (parent.cellIds.length && !contains(parent.cellIds, child.cellIds)))
    return false;
  if (parent.coverage === 'MEET') return true;
  if (child.coverage === 'MEET' || !contains(parent.eventIds, child.eventIds)) return false;
  if (parent.coverage === 'EVENTS') return true;
  if (parent.coverage !== child.coverage) return false;
  return parent.coverage === 'ROUNDS'
    ? contains(parent.roundIds, child.roundIds)
    : contains(parent.attemptIds, child.attemptIds);
}

export function isAdoptedRuleRef(manifest, ref) {
  return (
    ref.verification === 'EVENT_ADOPTED' &&
    Boolean(ref.clause.trim()) &&
    manifest.documents.some(
      (doc) =>
        doc.documentId === ref.documentId &&
        doc.documentDigest === ref.documentDigest &&
        doc.edition === ref.edition &&
        doc.applicabilityId === ref.applicabilityId &&
        doc.verification === 'EVENT_ADOPTED',
    )
  );
}

/**
 * Whether `ref` is an adopted rule of the manifest that the policy also cites.
 * @param {{ documents: any[] }} manifest
 * @param {{ ruleRefs: any[] }} policy
 * @param {any} ref
 */
export function citesAdoptedRule(manifest, policy, ref) {
  return isAdoptedRuleRef(manifest, ref) && policy.ruleRefs.some((cited) => isDeepStrictEqual(cited, ref));
}

/**
 * Whether a proposal has one effect, a manual outcome of the case `caseId` itself: the effect a paper extension of a
 * manual outcome (records/procedures/paper-extensions.mjs) is carried on.
 */
export function soleCaseOutcome(proposal, caseId) {
  const [effect] = proposal.effects;
  return (
    proposal.effects.length === 1 &&
    effect.kind === 'MANUAL_OUTCOME_ONLY' &&
    effect.target.targetKind === 'PROCEDURE' &&
    effect.target.targetId === caseId
  );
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

/** Policy groups in the order in which registration reads their supporting documents. */
export function procedurePolicyGroups(bundle) {
  return [
    bundle.noticePolicies,
    bundle.deadlinePolicies,
    bundle.publicationPolicies,
    bundle.appealPolicies,
    bundle.feePolicies ?? [],
    bundle.reportPolicies ?? [],
  ];
}

export function policyCitations(policy) {
  return [...(policy.ruleRefs ?? policy.finalityRuleRefs ?? []), ...(policy.waiverRuleRefs ?? [])];
}

function validBundleReferences(bundle, requireClosure = bundle.activation !== 'UNVERIFIED') {
  const { noticePolicies, deadlinePolicies, appealPolicies } = bundle;
  for (const policies of procedurePolicyGroups(bundle)) {
    if (new Set(policies.map((policy) => policy.policyId)).size !== policies.length) return false;
  }
  if (!requireClosure) return true;
  const deadlines = new Set(deadlinePolicies.map((policy) => policy.policyId));
  return [...noticePolicies, ...appealPolicies, ...(bundle.reportPolicies ?? [])].every(
    ({ deadlinePolicyId }) => deadlinePolicyId === null || deadlines.has(deadlinePolicyId),
  );
}

// Verify a newly entered source zone against the current timezone database.
// Archived records use their saved offset for reproducible UTC reconciliation.
function validReceiptClocks({ payload }) {
  const times = [payload.receiptEvidence, payload.reportedTime, payload.incidentTime, payload.received].filter(Boolean);
  const entries = [
    [payload.synchronizedAt, payload.synchronizedSource],
    ...times.flatMap((t) => [
      [t.occurredAt, t.occurredSource],
      [t.recordedAt, t.recordedSource],
    ]),
  ];
  return entries.every(([instant, source]) => {
    if (!source) return true;
    if (!matchesSourceTime(instant, source)) return false;
    resolveSourceTime(source.localTime + source.offset, source.timeZone);
    return true;
  });
}

export const procedureInvariants = {
  TemporalEvidence: (time) =>
    matchesSourceTime(time.occurredAt, time.occurredSource) && matchesSourceTime(time.recordedAt, time.recordedSource),
  ProcedureCase: (filing) => matchesSourceTime(filing.synchronizedAt, filing.synchronizedSource),
  RecordCaseReceiptCommand: validReceiptClocks,
  RecordAppealReceiptCommand: validReceiptClocks,
  RecordPartySubmissionCommand: validReceiptClocks,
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

export const resultIssueFormats = {
  IssuePreliminaryResults: {
    kind: 'preliminary-issues',
    schema: 'PreliminaryIssueRecord',
    mediaType: 'application/vnd.saika.preliminary-result-authority+json',
  },
  CertifyFinalResults: {
    kind: 'final-certifications',
    schema: 'FinalCertificationRecord',
    mediaType: 'application/vnd.saika.final-result-authority+json',
  },
};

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
