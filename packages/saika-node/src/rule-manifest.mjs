// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest, containsScope, isAdoptedRuleRef } from './procedure-validation.mjs';
import { currentAuthorityRecord } from './records/authority/authority-records.mjs';
import { appointmentInTerm, effectiveAppointment } from './records/authority/delegations.mjs';
import { checkFeeResolutions, chooseFeePolicy } from './records/authority/fee-policy-conflict.mjs';
import { checkRuleClosure, requireVerified } from './records/authority/rule-closure.mjs';
import { procedureRecord } from './records/cases/procedure-records.mjs';
import { validateRecord } from './wire.mjs';

/**
 * @typedef {import('./records/authority/rule-closure.mjs').AuthorityPolicy} AuthorityPolicy
 * @typedef {import('./records/authority/rule-closure.mjs').RuleField} RuleField
 * @typedef {import('./records/authority/rule-closure.mjs').Edition} Edition
 * @typedef {import('./records/authority/rule-closure.mjs').AuthorityRule} AuthorityRule
 */

function snapshot(db, workspace, meet, kind, id, version = null) {
  const row = db
    .prepare(
      `SELECT record FROM authority_registry
    WHERE workspace=? AND meet=? AND kind=? AND id=? AND (? IS NULL OR version=?)
    ORDER BY version DESC LIMIT 1`,
    )
    .get(workspace, meet, kind, id, version, version);
  requireVerified(row);
  return JSON.parse(row.record);
}

export function readBundle(db, workspace, meet, digest) {
  const rows = db
    .prepare(
      `SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind='procedure-bundles'
    AND json_extract(record,'$.bundleDigest')=? LIMIT 2`,
    )
    .all(workspace, meet, digest);
  requireVerified(rows.length === 1);
  const bundle = JSON.parse(rows[0].record);
  const { bundleDigest, ...contents } = bundle;
  requireVerified(authorityPayloadDigest(contents) === bundleDigest);
  return bundle;
}

export function verifyManifest(db, blobs, workspace, principal, manifest, approval, now, previous) {
  const meet = principal.meetId;
  requireVerified(manifest.activation === 'VERIFIED_FOR_EVENT', 'RULE_ADOPTION_REQUIRED');
  requireVerified(manifest.scope.meetId === meet, 'MANIFEST_SCOPE_MISMATCH');
  const policies = manifest.authorityPolicyPins.map(({ policyId, policyRevision }) =>
    snapshot(db, workspace, meet, 'authority-policies', policyId, BigInt(policyRevision)),
  );
  const bundle = readBundle(db, workspace, meet, manifest.procedureBundleDigest);
  checkRuleClosure(manifest, policies, bundle);
  const attestations = approval.verifierAttestations;
  requireVerified(
    Array.isArray(attestations) && attestations.length === manifest.verifiedByAppointmentIds.length,
    'VERIFIER_ATTESTATION_REQUIRED',
  );
  const people = new Set();
  const appointments = new Set();
  for (const id of manifest.verifiedByAppointmentIds) {
    const app = effectiveAppointment(
      db,
      workspace,
      snapshot(db, workspace, meet, 'appointments', id),
      manifest.scope,
      now,
    );
    const attestation = attestations.find(
      (entry) => entry.appointmentId === id && entry.generation === app.generation && entry.personId === app.personId,
    );
    requireVerified(
      !appointments.has(id) &&
        !people.has(app.personId) &&
        attestation &&
        app.eligibleFunctions.includes('ConfirmRuleManifest') &&
        appointmentInTerm(app, manifest.scope, now),
      'VERIFIER_NOT_AUTHORIZED',
    );
    people.add(app.personId);
    appointments.add(id);
    requireVerified(
      Array.isArray(attestation.evidenceRefs) &&
        attestation.evidenceRefs.length > 0 &&
        attestation.evidenceRefs.length <= 64,
      'VERIFIER_ATTESTATION_REQUIRED',
    );
    for (const ref of attestation.evidenceRefs)
      blobs.content(workspace, principal.principalId, validateRecord('EvidenceRef', ref).digest, manifest.scope);
  }
  checkFeeResolutions(db, workspace, manifest, bundle, attestations, now);
  if (
    previous &&
    !isDeepStrictEqual(
      { ...previous, revision: manifest.revision, verifiedByAppointmentIds: manifest.verifiedByAppointmentIds },
      manifest,
    )
  ) {
    const previousDigest = authorityPayloadDigest(previous);
    const proposedDigest = authorityPayloadDigest(manifest);
    requireVerified(
      attestations.some(
        ({ ruleChangeReview: review, evidenceRefs }) =>
          review?.previousManifestDigest === previousDigest &&
          review.proposedManifestDigest === proposedDigest &&
          evidenceRefs.some((ref) => isDeepStrictEqual(ref, review.evidenceRef)),
      ),
      'RULE_CHANGE_REVIEW_REQUIRED',
    );
  }
  for (const digest of new Set([
    manifest.calculationBundleDigest,
    ...manifest.documents.map((item) => item.documentDigest),
  ])) {
    blobs.content(workspace, principal.principalId, digest, manifest.scope);
  }
}

export function resolveManifestPolicy(db, workspace, meet, manifest, policyId) {
  const pin = manifest.authorityPolicyPins.find((item) => item.policyId === policyId);
  requireVerified(pin, 'RULE_REFERENCES_INCOMPLETE');
  const policy = snapshot(db, workspace, meet, 'authority-policies', pin.policyId, BigInt(pin.policyRevision));
  requireVerified(authorityPayloadDigest(policy) === pin.policyDigest);
  return policy;
}

/**
 * @typedef {object} ResolvedProcedure
 * @property {import('@sasakiuri/saika-protocol/v3').EventRuleManifest} manifest
 * @property {import('@sasakiuri/saika-protocol/v3').AuthorityPolicy} policy
 * @property {import('@sasakiuri/saika-protocol/v3').ProcedureBundle} bundle
 */

/**
 * Resolve the current adoption of an immutable policy. Historical manifests cannot authorize new decisions.
 * @returns {ResolvedProcedure}
 */
export function resolveAdoptedPolicy(db, workspace, meet, policyId) {
  const row = db
    .prepare(
      `SELECT record FROM authority_registry r WHERE workspace=? AND meet=? AND kind='rules'
    AND NOT EXISTS (SELECT 1 FROM authority_registry newer WHERE newer.workspace=r.workspace AND newer.kind=r.kind AND newer.id=r.id AND newer.version>r.version)
    AND EXISTS (SELECT 1 FROM json_each(r.record,'$.authorityPolicyPins') WHERE json_extract(value,'$.policyId')=?) LIMIT 2`,
    )
    .all(workspace, meet, policyId);
  requireVerified(row.length === 1, 'RULE_ADOPTION_REQUIRED');
  const manifest = JSON.parse(row[0].record);
  requireVerified(manifest.activation === 'VERIFIED_FOR_EVENT', 'RULE_ADOPTION_REQUIRED');
  const policy = resolveManifestPolicy(db, workspace, meet, manifest, policyId);
  return { manifest, policy, bundle: readBundle(db, workspace, meet, manifest.procedureBundleDigest) };
}

/** Retrieve the adopted procedure that governed an issued decision, even after later event revisions. */
export function resolveIssuedProcedure(db, workspace, meet, decision) {
  return resolveRecordedProcedure(db, workspace, meet, {
    ...decision.authority,
    manifestDigest: decision.proposal.ruleManifestDigest,
  });
}

/** The adopted procedure of an issued decision, with the appeal remedy (`remedy`) that the decision named. */
export function resolveIssuedRemedy(db, workspace, meet, decision) {
  const issued = resolveIssuedProcedure(db, workspace, meet, decision);
  return {
    ...issued,
    remedy: issued.bundle.appealPolicies.find((p) => p.policyId === decision.proposal.appealPolicyId),
  };
}

/** @returns {ResolvedProcedure} */
export function resolveRecordedProcedure(db, workspace, meet, { policyId, policyRevision, manifestDigest }) {
  const authority = snapshot(db, workspace, meet, 'authority-policies', policyId, BigInt(policyRevision));
  const rows = db
    .prepare("SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind='rules' AND id=?")
    .all(workspace, meet, authority.eventRuleManifestId);
  const manifest = rows
    .map((row) => JSON.parse(row.record))
    .find((m) => m.activation === 'VERIFIED_FOR_EVENT' && authorityPayloadDigest(m) === manifestDigest);
  requireVerified(
    manifest?.authorityPolicyPins.some(
      (pin) =>
        pin.policyId === authority.policyId &&
        pin.policyRevision === authority.policyRevision &&
        pin.policyDigest === authorityPayloadDigest(authority),
    ),
    'ISSUED_PROCEDURE_UNAVAILABLE',
  );
  return { manifest, policy: authority, bundle: readBundle(db, workspace, meet, manifest.procedureBundleDigest) };
}

function currentManifests(db, workspace, meet) {
  return db
    .prepare(
      `SELECT r.record FROM authority_registry r WHERE workspace=? AND meet=? AND kind='rules'
      AND NOT EXISTS(SELECT 1 FROM authority_registry n WHERE n.workspace=r.workspace AND n.kind=r.kind AND n.id=r.id AND n.version>r.version)`,
    )
    .all(workspace, meet)
    .map((row) => JSON.parse(row.record));
}

// The register identifies the editions expected for this result scope. Recheck current adoption,
// including bundles registered before publication-clause validation was introduced.
export function resolvePublicationBasis(db, workspace, scope, basis, purpose) {
  const rules = basis.filter((item) => item.kind === 'RULE');
  const engines = basis.filter((item) => item.kind === 'ENGINE');
  const calculationDigests = new Set();
  const procedurePins = [];
  let publicationPolicy;
  requireVerified(rules.length, 'PUBLICATION_RULE_NOT_CURRENT');
  for (const rule of rules) {
    const manifest = currentAuthorityRecord(db, workspace, scope.meetId, 'rules', rule.id);
    requireVerified(
      manifest &&
        manifest.activation === 'VERIFIED_FOR_EVENT' &&
        manifest.revision === rule.revision &&
        authorityPayloadDigest(manifest) === rule.digest &&
        containsScope(manifest.scope, scope),
      'PUBLICATION_RULE_NOT_CURRENT',
    );
    calculationDigests.add(manifest.calculationBundleDigest);
    const bundle = readBundle(db, workspace, scope.meetId, manifest.procedureBundleDigest);
    const applicable = bundle.publicationPolicies.filter((policy) => policy.purpose === purpose);
    requireVerified(containsScope(bundle.scope, scope) && applicable.length === 1, 'PUBLICATION_POLICY_UNRESOLVED');
    const policy = applicable[0];
    requireVerified(
      policy.ruleRefs.every((ref) => isAdoptedRuleRef(manifest, ref)),
      'PUBLICATION_RULE_NOT_ADOPTED',
    );
    const policyDigest = authorityPayloadDigest(policy);
    requireVerified(!publicationPolicy || publicationPolicy.digest === policyDigest, 'PUBLICATION_POLICY_UNRESOLVED');
    publicationPolicy = { id: policy.policyId, digest: policyDigest, policy };
    procedurePins.push({ id: bundle.bundleId, revision: bundle.revision, digest: bundle.bundleDigest });
  }
  const declared = new Set(engines.map((engine) => engine.digest));
  requireVerified(
    declared.size === calculationDigests.size && [...calculationDigests].every((hash) => declared.has(hash)),
    'PUBLICATION_ENGINE_NOT_ADOPTED',
  );
  return {
    ...(publicationPolicy.policy.resultRelease
      ? {
          resultRelease: publicationPolicy.policy.resultRelease,
          requiredOfficialRoles: publicationPolicy.policy.requiredOfficialRoles,
        }
      : {}),
    ...(purpose === 'PRELIMINARY_RESULTS' && {
      allowAnnotatedUnresolvedProtests: publicationPolicy.policy.allowAnnotatedUnresolvedProtests,
      requireAllRelatedDecisionEffectsApplied: publicationPolicy.policy.requireAllRelatedDecisionEffectsApplied,
    }),
    policyId: publicationPolicy.id,
    policyDigest: publicationPolicy.digest,
    procedureDigest: authorityPayloadDigest(procedurePins),
    ruleBasisDigest: authorityPayloadDigest(basis),
  };
}

// Each adopted bundle describes one result scope. A named policy resolves multiple posting clocks.
export function resolvePostingProcedure(db, workspace, scope, basis) {
  const matches = new Map();
  for (const rule of basis.filter((item) => item.kind === 'RULE')) {
    const manifest = snapshot(db, workspace, scope.meetId, 'rules', rule.id);
    requireVerified(
      manifest.activation === 'VERIFIED_FOR_EVENT' &&
        manifest.revision === rule.revision &&
        authorityPayloadDigest(manifest) === rule.digest &&
        containsScope(manifest.scope, scope),
      'PUBLICATION_RULE_NOT_CURRENT',
    );
    const bundle = readBundle(db, workspace, scope.meetId, manifest.procedureBundleDigest);
    const preliminary = bundle.publicationPolicies.find((policy) => policy.purpose === 'PRELIMINARY_RESULTS');
    const selectedId = preliminary?.postingNoticePolicyId;
    const notices = selectedId ? bundle.noticePolicies.filter((n) => n.policyId === selectedId) : bundle.noticePolicies;
    requireVerified(
      !selectedId ||
        notices.some(
          (n) =>
            n.purpose === 'OFFICIAL_POSTING' &&
            bundle.deadlinePolicies.some((d) => d.policyId === n.deadlinePolicyId && d.trigger === 'OFFICIAL_POSTING'),
        ),
      'POSTING_POLICY_UNRESOLVED',
    );
    for (const notice of notices) {
      if (notice.purpose !== 'OFFICIAL_POSTING') continue;
      const deadline = bundle.deadlinePolicies.find((d) => d.policyId === notice.deadlinePolicyId);
      if (deadline?.trigger !== 'OFFICIAL_POSTING') continue;
      requireVerified(
        [...notice.ruleRefs, ...deadline.ruleRefs].every((r) => isAdoptedRuleRef(manifest, r)),
        'POSTING_POLICY_UNRESOLVED',
      );
      const terms = { notice, deadline };
      matches.set(authorityPayloadDigest(terms), terms);
    }
  }
  requireVerified(matches.size <= 1, 'POSTING_POLICY_UNRESOLVED');
  return matches.values().next().value ?? null;
}

export function resolveReportPolicy(db, workspace, meet, policyId, scope) {
  const matches = [];
  for (const manifest of currentManifests(db, workspace, meet)) {
    if (manifest.activation !== 'VERIFIED_FOR_EVENT') continue;
    const bundle = readBundle(db, workspace, meet, manifest.procedureBundleDigest);
    for (const policy of bundle.reportPolicies ?? []) {
      if (
        policy.policyId === policyId &&
        containsScope(manifest.scope, scope ?? policy.scope) &&
        (!scope || containsScope(policy.scope, scope))
      ) {
        const deadlinePolicy =
          bundle.deadlinePolicies.find((item) => item.policyId === policy.deadlinePolicyId) ?? null;
        matches.push({ manifest, policy, deadlinePolicy });
      }
    }
  }
  requireVerified(matches.length === 1, 'REPORT_POLICY_UNAVAILABLE');
  return matches[0];
}

/** Resolve the fee schedule for a filing without changing its admission or ruling. */
export function resolveCaseFee(db, workspace, filing, currency, policyId, prior) {
  const meet = filing.scope.meetId;
  let editions;
  let requiredId;
  if (prior) {
    const manifest = snapshot(db, workspace, meet, 'rules', prior.manifestId, BigInt(prior.manifestRevision));
    requireVerified(authorityPayloadDigest(manifest) === prior.manifestDigest, 'FEE_POLICY_UNAVAILABLE');
    editions = [manifest];
    requiredId = prior.policyId;
  } else if (filing.caseKind === 'APPEAL') {
    const row = db
      .prepare(
        `SELECT d.record FROM procedure_records d JOIN case_receipts r
      ON d.workspace=r.workspace AND d.case_id=r.case_id WHERE d.workspace=? AND r.meet_id=? AND d.kind='decisions' AND d.id=?`,
      )
      .get(workspace, meet, filing.appealedDecisionId ?? null);
    requireVerified(row, 'FEE_POLICY_UNAVAILABLE');
    const decision = JSON.parse(row.record);
    requireVerified(containsScope(decision.proposal.scope, filing.scope), 'FEE_POLICY_UNAVAILABLE');
    const { manifest, bundle } = resolveIssuedProcedure(db, workspace, meet, decision);
    const appeal = bundle.appealPolicies.find(
      (item) => item.policyId === decision.proposal.appealPolicyId && containsScope(item.scope, filing.scope),
    );
    requireVerified(appeal?.feePolicyRef, 'FEE_POLICY_UNAVAILABLE');
    requiredId = appeal.feePolicyRef;
    editions = [manifest];
  } else {
    const route = procedureRecord(db, workspace, 'routing', filing.caseId);
    if (route) editions = [resolveRecordedProcedure(db, workspace, meet, route.value).manifest];
    else editions = currentManifests(db, workspace, meet);
  }
  const matches = [];
  for (const manifest of editions) {
    if (manifest.activation !== 'VERIFIED_FOR_EVENT' || !containsScope(manifest.scope, filing.scope)) continue;
    const bundle = readBundle(db, workspace, meet, manifest.procedureBundleDigest);
    for (const fee of bundle.feePolicies ?? []) {
      if (
        fee.caseKind === filing.caseKind &&
        fee.currency === currency &&
        containsScope(fee.scope, filing.scope) &&
        (!requiredId || fee.policyId === requiredId)
      )
        matches.push({ manifest, fee, bundle });
    }
  }
  const selected = chooseFeePolicy(matches, filing.scope, policyId);
  return prior?.feeResolutionId ? { ...selected, resolutionId: prior.feeResolutionId } : selected;
}
