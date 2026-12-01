// SPDX-License-Identifier: MIT
import { authorityPayloadDigest, manifestPoliciesMatch } from './procedure-validation.mjs';
import { ApiError, validateRecord } from './wire.mjs';

function requireVerified(condition, code = 'RULE_REFERENCES_INCOMPLETE') {
  if (!condition) throw new ApiError(409, code);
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

function readBundle(db, workspace, meet, digest) {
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

function checkClosure(manifest, policies, bundle) {
  requireVerified(manifestPoliciesMatch(manifest, policies));
  requireVerified(containsScope(bundle.scope, manifest.scope));
  const adopted = new Map();
  for (const ref of manifest.documents) {
    requireVerified(ref.verification === 'EVENT_ADOPTED');
    const old = adopted.get(ref.documentId);
    requireVerified(
      !old ||
        (old.documentDigest === ref.documentDigest &&
          old.edition === ref.edition &&
          old.applicabilityId === ref.applicabilityId),
    );
    adopted.set(ref.documentId, ref);
  }
  const editions = new Set(manifest.adoptionEvidence?.map((item) => item.documentId));
  requireVerified(
    editions.size === adopted.size &&
      editions.size === manifest.adoptionEvidence?.length &&
      [...editions].every((id) => adopted.has(id)),
  );
  const procedures = [
    ...bundle.deadlinePolicies,
    ...bundle.appealPolicies,
    ...bundle.noticePolicies,
    ...bundle.publicationPolicies,
  ];
  const ruleRefs = [...policies, ...procedures].flatMap((item) => item.ruleRefs ?? item.finalityRuleRefs ?? []);
  for (const ref of ruleRefs) {
    const source = adopted.get(ref.documentId);
    requireVerified(
      source &&
        ref.documentDigest === source.documentDigest &&
        ref.edition === source.edition &&
        ref.applicabilityId === source.applicabilityId,
    );
  }
  const deadlines = new Set(bundle.deadlinePolicies.map((item) => item.policyId));
  for (const policy of policies) {
    requireVerified(containsScope(manifest.scope, policy.scope));
    requireVerified(bundle.noticePolicies.some((item) => item.policyId === policy.noticePolicyId));
    requireVerified(
      bundle.appealPolicies.some(
        (item) => item.policyId === policy.appealPolicyId && containsScope(item.scope, policy.scope),
      ),
    );
  }
  for (const procedure of [...bundle.appealPolicies, ...bundle.noticePolicies]) {
    requireVerified(procedure.deadlinePolicyId === null || deadlines.has(procedure.deadlinePolicyId));
  }
  for (const appeal of bundle.appealPolicies) {
    requireVerified(containsScope(bundle.scope, appeal.scope));
    requireVerified(appeal.ordinaryAppealAllowed === (appeal.meritsAuthorityPolicyId !== null));
    for (const id of [
      appeal.admissibilityAuthorityPolicyId,
      appeal.meritsAuthorityPolicyId,
      appeal.correctionAuthorityPolicyId,
    ]) {
      requireVerified(
        id === null || policies.some((policy) => policy.policyId === id && containsScope(policy.scope, appeal.scope)),
      );
    }
    // Stay-scope and fee instruments do not have a verified registry in this service yet.
    requireVerified(
      appeal.automaticStay === 'NONE' && appeal.stayScopePolicyId === null && appeal.feePolicyRef === null,
    );
  }
}

export function verifyManifest(db, blobs, workspace, principal, manifest, approval, now) {
  const meet = principal.meetId;
  requireVerified(manifest.activation === 'VERIFIED_FOR_EVENT', 'RULE_ADOPTION_REQUIRED');
  requireVerified(manifest.scope.meetId === meet, 'MANIFEST_SCOPE_MISMATCH');
  const policies = manifest.authorityPolicyPins.map(({ policyId, policyRevision }) =>
    snapshot(db, workspace, meet, 'authority-policies', policyId, BigInt(policyRevision)),
  );
  const bundle = readBundle(db, workspace, meet, manifest.procedureBundleDigest);
  checkClosure(manifest, policies, bundle);
  const attestations = approval.verifierAttestations;
  requireVerified(
    Array.isArray(attestations) && attestations.length === manifest.verifiedByAppointmentIds.length,
    'VERIFIER_ATTESTATION_REQUIRED',
  );
  const people = new Set();
  const appointments = new Set();
  for (const id of manifest.verifiedByAppointmentIds) {
    const app = snapshot(db, workspace, meet, 'appointments', id);
    const attestation = attestations.find(
      (entry) => entry.appointmentId === id && entry.generation === app.generation && entry.personId === app.personId,
    );
    requireVerified(
      !appointments.has(id) &&
        !people.has(app.personId) &&
        attestation &&
        containsScope(app.scope, manifest.scope) &&
        app.eligibleFunctions.includes('ConfirmRuleManifest') &&
        Date.parse(app.validFrom) <= now &&
        now < Date.parse(app.validUntil) &&
        (!app.endedAt || now < Date.parse(app.endedAt)),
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

/** Resolve the current adoption of an immutable policy. Historical manifests cannot authorize new decisions. */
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
  const authority = snapshot(
    db,
    workspace,
    meet,
    'authority-policies',
    decision.authority.policyId,
    BigInt(decision.authority.policyRevision),
  );
  const rows = db
    .prepare("SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind='rules' AND id=?")
    .all(workspace, meet, authority.eventRuleManifestId);
  const manifest = rows
    .map((row) => JSON.parse(row.record))
    .find(
      (m) =>
        m.activation === 'VERIFIED_FOR_EVENT' && authorityPayloadDigest(m) === decision.proposal.ruleManifestDigest,
    );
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
