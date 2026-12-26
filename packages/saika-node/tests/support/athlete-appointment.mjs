// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

import { authorityPayloadDigest } from '../../src/procedure-validation.mjs';

export async function verifyAthleteAppointment({
  call,
  command,
  send,
  grant,
  saveGrants,
  approve,
  refs,
  meeting,
  registrar,
  register,
  appointment,
  manifest,
  bundle,
  routingPolicy,
}) {
  const personId = randomUUID(),
    entry = randomUUID(),
    otherEntry = randomUUID(),
    duty = randomUUID();
  saveGrants(grant);
  async function upload(bytes, mediaType) {
    const input = {
      uploadId: randomUUID(),
      expectedSize: String(bytes.length),
      expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    };
    const start = await send(command('BeginBlobUpload', { ...input, mediaType, scope: appointment.scope }));
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.equal(
      (
        await call('PUT', '/blob-uploads/' + input.uploadId + '/content', bytes, {
          'content-type': 'application/octet-stream',
          'content-range': 'bytes 0-' + (bytes.length - 1) + '/' + bytes.length,
        })
      ).status,
      200,
    );
    assert.equal((await send(command('CompleteBlobUpload', input))).status, 200);
    return input.expectedDigest;
  }
  const entryBytes = Buffer.from(
    JSON.stringify({
      meetId: grant.meetId,
      personId,
      enteredEventIds: [entry, otherEntry],
      asOf: new Date().toISOString(),
    }),
  );
  const entrySnapshotDigest = await upload(entryBytes, 'application/json');
  const documentDigest = await upload(
    Buffer.from(
      'Synthetic meet eligibility 4. A listed entrant may record minutes only for events they have not entered.',
    ),
    'text/plain',
  );
  saveGrants(registrar);
  const manifestId = randomUUID();
  const ruleRef = {
    ...manifest.documents[0],
    documentId: randomUUID(),
    applicabilityId: randomUUID(),
    documentDigest,
    edition: 'Synthetic local edition A',
    clause: 'Eligibility 4',
    verification: 'EVENT_ADOPTED',
  };
  const policy = {
    ...routingPolicy,
    decisionKind: 'APPOINTMENT_REVIEW',
    policyId: randomUUID(),
    eventRuleManifestId: manifestId,
    ruleRefs: [ruleRef],
    appealPolicyId: randomUUID(),
    noticePolicyId: randomUUID(),
  };
  await register('RegisterAuthorityPolicy', { policy, approvalEvidence: refs }, policy.policyId);
  const procedure = {
    activation: 'UNVERIFIED',
    scope: appointment.scope,
    revision: '0',
    bundleId: randomUUID(),
    deadlinePolicies: [],
    publicationPolicies: [],
    noticePolicies: [
      { ...bundle.noticePolicies[0], policyId: policy.noticePolicyId, deadlinePolicyId: null, ruleRefs: [ruleRef] },
    ],
    appealPolicies: [
      {
        ...bundle.appealPolicies[0],
        policyId: policy.appealPolicyId,
        admissibilityAuthorityPolicyId: policy.policyId,
        ordinaryAppealAllowed: false,
        meritsAuthorityPolicyId: null,
        feePolicyRef: null,
        correctionAuthorityPolicyId: null,
        finalityRuleRefs: [ruleRef],
      },
    ],
  };
  const procedureBundleDigest = authorityPayloadDigest(procedure);
  await register(
    'RegisterProcedureBundle',
    { bundle: { ...procedure, bundleDigest: procedureBundleDigest }, authorityEvidence: refs },
    procedure.bundleId,
  );
  const domestic = {
    ...manifest,
    manifestId,
    revision: '1',
    jurisdiction: 'JRSF',
    documents: [ruleRef],
    procedureBundleDigest,
    authorityPolicyPins: [
      {
        policyId: policy.policyId,
        policyRevision: policy.policyRevision,
        policyDigest: authorityPayloadDigest(policy),
      },
    ],
    adoptionEvidence: [
      {
        ...manifest.adoptionEvidence[0],
        documentId: ruleRef.documentId,
        adoptionReference: 'Synthetic appointment resolution A',
      },
    ],
  };
  const attestation = {
    verifierAttestations: [
      {
        personId: appointment.personId,
        appointmentId: appointment.appointmentId,
        generation: appointment.generation,
        evidenceRefs: refs,
      },
    ],
  };
  await register('ConfirmRuleManifest', { expectedManifestRevision: '0', manifest: domestic }, manifestId, attestation);
  const candidate = {
    ...appointment,
    personId,
    appointmentId: randomUUID(),
    role: 'CLERK',
    basis: [ruleRef],
    eligibleFunctions: ['RecordTechnicalMeeting'],
    scope: { ...appointment.scope, coverage: 'EVENTS', eventIds: [duty] },
  };
  const review = { manifestId: domestic.manifestId, manifestRevision: domestic.revision, ruleRef, entrySnapshotDigest };
  const checker = randomUUID();
  async function reviewAppointment(record, terms = review) {
    saveGrants(registrar);
    const payload = { appointment: record };
    approve({
      workspaceId: grant.workspaceId,
      meetId: grant.meetId,
      principalId: grant.principalId,
      authorityId: appointment.appointingAuthorityId,
      operation: 'RegisterOfficialAppointment',
      payloadDigest: authorityPayloadDigest(payload),
      validFrom: grant.validFrom,
      validUntil: grant.validUntil,
      verifiedByPersonId: checker,
      verificationMethod: 'Compared the complete synthetic entry list with the adopted appointment clause.',
      evidenceRefs: refs,
      qualificationEvidenceRefs: refs,
      compatibilityEvidenceRefs: [{ kind: 'SOURCE_SNAPSHOT', digest: entrySnapshotDigest }],
      domesticAthleteReview: terms,
    });
    return send({ ...command('RegisterOfficialAppointment', payload), targetId: record.appointmentId });
  }
  for (const [changes, code] of [
    [{ scope: appointment.scope }, 'ATHLETE_DUTY_EVENTS_OVERLAP'],
    [{ scope: { ...candidate.scope, eventIds: [duty, otherEntry] } }, 'ATHLETE_DUTY_EVENTS_OVERLAP'],
    [{ personId: randomUUID() }, 'ENTRY_SNAPSHOT_MISMATCH'],
  ])
    assert.equal((await reviewAppointment({ ...candidate, ...changes })).body.code, code);
  const issued = await reviewAppointment(candidate);
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  const url = '/resources/appointments/' + candidate.appointmentId + '/athlete-review?revision=' + candidate.generation;
  const record = (await call('GET', url)).body;
  assert.deepEqual(record.review, review);
  assert.equal(record.verifiedByPersonId, checker);
  assert.deepEqual(record.dutyScope, candidate.scope);
  saveGrants({ ...registrar, principalId: randomUUID() });
  assert.equal((await call('GET', url)).status, 404);
  saveGrants({
    ...grant,
    personId,
    permission: 'meeting-recorder',
    appointmentId: candidate.appointmentId,
    appointmentGeneration: candidate.generation,
  });
  const minutes = async (eventId) => {
    const meetingId = randomUUID();
    return send({
      ...command('RecordTechnicalMeeting', {
        ...meeting.original.payload,
        meetingId,
        scope: { ...candidate.scope, eventIds: [eventId] },
      }),
      targetId: meetingId,
    });
  };
  assert.equal((await minutes(duty)).status, 200);
  assert.equal((await minutes(entry)).status, 403);
  saveGrants(registrar);
  await register(
    'EndOfficialAppointment',
    {
      appointmentId: candidate.appointmentId,
      expectedGeneration: candidate.generation,
      effectiveAt: new Date().toISOString(),
      reason: 'Review eligibility for the next appointment.',
      evidenceRefs: refs,
    },
    candidate.appointmentId,
  );
  const international = { ...domestic, jurisdiction: 'ISSF', revision: '2' };
  await register(
    'ConfirmRuleManifest',
    { expectedManifestRevision: domestic.revision, manifest: international },
    international.manifestId,
    {
      verifierAttestations: attestation.verifierAttestations.map((verification) => ({
        ...verification,
        ruleChangeReview: {
          previousManifestDigest: authorityPayloadDigest(domestic),
          proposedManifestDigest: authorityPayloadDigest(international),
          impact: 'Reassess the domestic dual-role appointment under the proposed international jurisdiction.',
          evidenceRef: verification.evidenceRefs[0],
        },
      })),
    },
  );
  const renewal = { ...candidate, generation: String(BigInt(candidate.generation) + 2n) };
  assert.equal((await reviewAppointment(renewal)).body.code, 'ATHLETE_REVIEW_RULE_NOT_ADOPTED');
  assert.equal(
    (await reviewAppointment(renewal, { ...review, manifestRevision: international.revision })).body.code,
    'ATHLETE_REVIEW_RULE_NOT_ADOPTED',
  );
  assert.deepEqual((await call('GET', url)).body, record);
  assert.equal((await call('GET', url.split('?')[0])).status, 404);
  saveGrants(grant);
  assert.deepEqual((await call('GET', '/blobs/' + entrySnapshotDigest)).body, entryBytes);
  return { registrar, url, record };
}
