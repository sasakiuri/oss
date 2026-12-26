// SPDX-License-Identifier: Apache-2.0
// Common registration data for HTTP and in-process scenarios. Each call builds a new payload.
import { randomUUID } from 'node:crypto';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';

/** A copy of the protocol's example payload for `operation`. */
export const example = (operation) =>
  structuredClone(fixtures.find((item) => item.operation === operation).value.payload);

/** Sets `record[field]` to the digest of the other fields. */
export function seal(record, field) {
  const { [field]: _old, ...body } = record;
  record[field] = digest(body);
  return record;
}

export function registrationApproval({ workspaceId, meetId, grant, authorityId, refs }, operation, payload, extra) {
  return {
    workspaceId,
    meetId,
    principalId: grant.principalId,
    authorityId,
    operation,
    payloadDigest: digest(payload),
    validFrom: grant.validFrom,
    validUntil: grant.validUntil,
    verifiedByPersonId: randomUUID(),
    verificationMethod: 'Synthetic appointment and adoption check',
    evidenceRefs: refs,
    ...extra,
  };
}

export function meetingAppointment({ scope, grant, authorityId, doc, refs }) {
  const { appointment } = example('RegisterOfficialAppointment');
  Object.assign(appointment, {
    role: 'RTS_JURY',
    scope,
    validFrom: grant.validFrom,
    validUntil: grant.validUntil,
    appointingAuthorityId: authorityId,
    basis: [doc],
    instrumentRefs: refs,
    eligibleFunctions: [
      'ConfirmRuleManifest',
      'RouteCase',
      'LinkCases',
      'FreezeCaseRecord',
      'ConstitutePanel',
      'DraftDecision',
      'OpenDeliberation',
      'RecordBallot',
      'CloseBallot',
      'IssueDecision',
      'RecordDecisionNotice',
      'RecordDecisionApplication',
      'ConfirmDecisionApplication',
      'ReferToExternalAuthority',
      'CloseProcedureCase',
    ],
  });

  return appointment;
}

/** Service on the reporting party, personally delivered and without a deadline. */
export const personalNotice = (noticePolicyId, doc) => ({
  policyId: noticePolicyId,
  purpose: 'DECISION_SERVICE',
  allowedChannels: ['PERSONAL_DELIVERY'],
  recipientSources: ['REPORTER'],
  deadlinePolicyId: null,
  ruleRefs: [doc],
});
/** A final decision: no ordinary appeal, no stay and no reconsideration. */
export const restrictedAppeal = (appealPolicyId, scope, doc, authorityPolicyId) => ({
  policyId: appealPolicyId,
  scope,
  ordinaryAppealAllowed: false,
  standing: ['ATHLETE'],
  admissibilityAuthorityPolicyId: authorityPolicyId,
  meritsAuthorityPolicyId: null,
  deadlinePolicyId: null,
  automaticStay: 'NONE',
  stayScopePolicyId: null,
  correctionAuthorityPolicyId: null,
  finalityRuleRefs: [{ ...doc, clause: 'Ordinary appeal restrictions' }],
  feePolicyRef: null,
});

export function meetingBundle(scope, doc, policy) {
  const { bundle } = example('RegisterProcedureBundle');
  return Object.assign(bundle, {
    scope,
    deadlinePolicies: [],
    publicationPolicies: [],
    noticePolicies: [personalNotice(policy.noticePolicyId, doc)],
    appealPolicies: [restrictedAppeal(policy.appealPolicyId, scope, doc, policy.policyId)],
  });
}

export function adoption(doc, validFrom) {
  return {
    jurisdiction: 'LOCAL_NON_OFFICIAL',
    revision: '1',
    activation: 'VERIFIED_FOR_EVENT',
    documents: [doc],
    adoptionEvidence: [
      {
        documentId: doc.documentId,
        printing: 'One',
        effectiveDate: validFrom.slice(0, 10),
        adoptionReference: 'Synthetic meet resolution',
        corrigenda: 'None',
        variations: 'None',
        participantCategory: 'All participants',
      },
    ],
  };
}

export function authorityPin(policy) {
  return { policyId: policy.policyId, policyRevision: policy.policyRevision, policyDigest: digest(policy) };
}

export function attestation(appointment, refs) {
  return {
    appointmentId: appointment.appointmentId,
    personId: appointment.personId,
    generation: appointment.generation,
    evidenceRefs: refs,
  };
}

export async function registerSpecialist(register, policy, refs) {
  const specialist = {
    ...policy,
    policyId: randomUUID(),
    decisionKind: 'SAFEGUARDING_REFERRAL',
    method: 'EXTERNAL_RECORD_ONLY',
    referralAuthorities: ['Independent review office'],
  };
  await register('RegisterAuthorityPolicy', { policy: specialist, approvalEvidence: refs }, specialist.policyId);
  return specialist;
}

/** Confirm a subsequent edition, preserving any unchanged policies and bundle. */
export async function reviseEdition(
  { manifest, register, appointment },
  refs,
  { specialist = undefined, bundle = undefined, impact },
) {
  const updated = {
    ...manifest,
    revision: String(BigInt(manifest.revision) + 1n),
    procedureBundleDigest: bundle?.bundleDigest ?? manifest.procedureBundleDigest,
    authorityPolicyPins: specialist
      ? [...manifest.authorityPolicyPins, authorityPin(specialist)].sort((a, b) => a.policyId.localeCompare(b.policyId))
      : manifest.authorityPolicyPins,
  };
  await register(
    'ConfirmRuleManifest',
    { manifest: updated, expectedManifestRevision: manifest.revision },
    updated.manifestId,
    {
      verifierAttestations: [
        {
          ...attestation(appointment, refs),
          ruleChangeReview: {
            previousManifestDigest: digest(manifest),
            proposedManifestDigest: digest(updated),
            impact,
            evidenceRef: refs[0],
          },
        },
      ],
    },
  );
  return updated;
}

/** Allow ordinary appeals with a fixed fee under the successor edition. */
export function appealFeeBundle(bundle, individual) {
  const {
    scope,
    ruleRefs: [doc],
  } = individual;
  const newBundle = structuredClone(bundle);
  newBundle.bundleId = randomUUID();
  Object.assign(newBundle.appealPolicies[0], {
    ordinaryAppealAllowed: true,
    meritsAuthorityPolicyId: individual.policyId,
    admissibilityAuthorityPolicyId: individual.policyId,
  });
  const appealFee = {
    policyId: randomUUID(),
    scope,
    caseKind: 'APPEAL',
    currency: 'EUR',
    liabilityMinorUnits: '8500',
    ruleRefs: [doc],
    waiverRuleRefs: [],
  };
  newBundle.feePolicies = [appealFee];
  newBundle.appealPolicies[0].feePolicyRef = appealFee.policyId;
  return newBundle;
}
