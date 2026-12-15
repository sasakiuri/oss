// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import {
  authorityPayloadDigest,
  candidateMatchesPublication,
  decisionPoliciesMatch,
  manifestPoliciesMatch,
} from '../src/procedure-validation.mjs';
import { readCommand, validateRecord } from '../src/wire.mjs';

function command(name) {
  return structuredClone(fixtures.find(({ operation }) => operation === name).value);
}

function read(value) {
  return readCommand(Buffer.from(JSON.stringify(value)));
}

test('a draft may refer to an unregistered deadline while activation requires a unique closed set', () => {
  const registration = command('RegisterProcedureBundle');
  const { bundle } = registration.payload;
  const deadline = bundle.deadlinePolicies.pop();
  assert.deepEqual(read(registration), registration);
  for (const activation of ['VERIFIED_FOR_EVENT', 'TEST_ONLY']) {
    bundle.activation = activation;
    assert.throws(() => read(registration), { code: 'INVALID_RECORD' });
  }
  bundle.deadlinePolicies.push(deadline);
  assert.deepEqual(read(registration), registration);
  bundle.noticePolicies.push({ ...bundle.noticePolicies[0] });
  assert.throws(() => read(registration), { code: 'INVALID_RECORD' });
});

test('a proposal must name the notice and appeal policies bound to its authority in the active bundle', () => {
  const { proposal } = command('DraftDecision').payload;
  const { policy } = command('RegisterAuthorityPolicy').payload;
  const { bundle } = command('RegisterProcedureBundle').payload;
  const { manifest } = command('ConfirmRuleManifest').payload;
  policy.policyId = proposal.procedurePolicyId;
  policy.appealPolicyId = proposal.appealPolicyId;
  policy.activation = bundle.activation = 'TEST_ONLY';
  bundle.appealPolicies = [{ policyId: proposal.appealPolicyId, deadlinePolicyId: null }];
  manifest.authorityPolicyPins = [
    { policyId: policy.policyId, policyRevision: policy.policyRevision, policyDigest: authorityPayloadDigest(policy) },
  ];
  proposal.ruleManifestDigest = authorityPayloadDigest(manifest);
  assert.equal(decisionPoliciesMatch(proposal, policy, bundle, manifest), true);
  assert.equal(
    decisionPoliciesMatch({ ...proposal, noticePolicyId: proposal.proposalId }, policy, bundle, manifest),
    false,
  );
  assert.equal(decisionPoliciesMatch(proposal, policy, { ...bundle, noticePolicies: [] }, manifest), false);
  assert.equal(decisionPoliciesMatch(proposal, policy, { ...bundle, activation: 'UNVERIFIED' }, manifest), false);
  assert.equal(decisionPoliciesMatch(proposal, { ...policy, decisionKind: 'other' }, bundle, manifest), false);
  assert.equal(decisionPoliciesMatch(proposal, policy, bundle, { ...manifest, revision: '2' }), false);
});

test('a manifest pins the complete immutable policy record and revision independently of property insertion order', () => {
  const request = command('ConfirmRuleManifest');
  const { manifest } = request.payload;
  const { policy } = command('RegisterAuthorityPolicy').payload;
  const [pin] = manifest.authorityPolicyPins;
  assert.deepEqual(read(request), request);
  assert.equal(manifestPoliciesMatch(manifest, [Object.fromEntries(Object.entries(policy).reverse())]), true);
  for (const records of [
    [],
    [policy, policy],
    [{ ...policy, policyRevision: '1' }],
    [{ ...policy, decisionKind: 'other' }],
    [{ ...policy, eventRuleManifestId: request.targetId }],
  ]) {
    assert.equal(manifestPoliciesMatch(manifest, records), false);
  }
  const second = { ...policy, policyId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' };
  const secondPin = { ...pin, policyId: second.policyId, policyDigest: authorityPayloadDigest(second) };
  manifest.authorityPolicyPins.push(secondPin);
  assert.equal(manifestPoliciesMatch(manifest, [second, policy]), true);
  assert.deepEqual(read(request), request);
  for (const bad of [[pin, { ...pin, policyRevision: '1' }], [secondPin, pin], [{ ...pin, policyDigest: 'unknown' }]]) {
    manifest.authorityPolicyPins = bad;
    assert.throws(() => read(request), { code: 'INVALID_RECORD' });
  }
});

test('deadline trigger determines whether an absolute time, duration or an official review is expected', () => {
  const [reference] = command('RegisterProcedureBundle').payload.bundle.deadlinePolicies;
  const at = '2026-11-13T12:00:00Z';
  const valid = [
    reference,
    { ...reference, trigger: 'FIXED_TIME', fixedAt: at, boundary: 'INCLUSIVE' },
    { ...reference, trigger: 'OFFICIAL_POSTING', durationSeconds: '60' },
    ...['NOT_APPLICABLE', 'IMMEDIATE_REVIEW', 'BEFORE_NEXT_ACTION'].map((trigger) => ({ ...reference, trigger })),
  ];
  for (const policy of valid) assert.deepEqual(validateRecord('DeadlinePolicy', policy), policy);
  for (const change of [
    { trigger: 'FIXED_TIME' },
    { trigger: 'FIXED_TIME', fixedAt: '2026-02-30T00:00:00Z' },
    { trigger: 'PERSONAL_NOTICE' },
    { trigger: 'INCIDENT', durationSeconds: '9223372036854775808' },
    { trigger: 'NOT_APPLICABLE', durationSeconds: '1' },
    { trigger: 'DETERMINATION_REQUIRED', fixedAt: at },
    { trigger: 'DETERMINATION_REQUIRED', boundary: 'INCLUSIVE' },
  ]) {
    assert.throws(() => validateRecord('DeadlinePolicy', { ...reference, ...change }), { code: 'INVALID_RECORD' });
  }
});

test('translation submissions preserve provenance, text language, revision and confirmation', () => {
  const translated = command('RecordPartySubmission');
  assert.deepEqual(read(translated), translated);
  for (const field of Object.keys(translated.payload.translation)) {
    const incomplete = structuredClone(translated);
    delete incomplete.payload.translation[field];
    assert.throws(() => read(incomplete), { code: 'INVALID_RECORD' });
  }
  translated.payload.translation.translationRevision = '0';
  assert.throws(() => read(translated), { code: 'INVALID_RECORD' });
  translated.payload.translation.translationRevision = '2';
  translated.payload.translation.targetLanguage = ' ';
  assert.throws(() => read(translated), { code: 'INVALID_RECORD' });
  delete translated.payload.translation;
  assert.throws(() => read(translated), { code: 'INVALID_RECORD' });
  translated.payload.submissionKind = 'STATEMENT';
  assert.deepEqual(read(translated), translated);
});

test('informational publications can be recorded without starting deadlines or becoming official postings', () => {
  const posting = command('RecordOfficialPosting');
  assert.deepEqual(read(posting), posting);
  const { notice } = posting.payload;
  notice.publicationPurpose = 'LIVE_INFORMATION';
  assert.throws(() => read(posting), { code: 'INVALID_RECORD' });
  notice.purpose = 'INFORMATION';
  assert.throws(() => validateRecord('NoticeRecord', notice), { code: 'INVALID_RECORD' });
  notice.legalTriggerPolicyId = null;
  assert.deepEqual(validateRecord('NoticeRecord', notice), notice);
  assert.throws(() => read(posting), { code: 'INVALID_RECORD' });
  const candidate = command('CreateResultCandidate');
  candidate.payload.purpose = 'LIVE_INFORMATION';
  assert.deepEqual(read(candidate), candidate);
});

test('a formal results operation must resolve the same immutable candidate of the matching purpose and workspace', () => {
  for (const [operation, publicationPurpose] of [
    ['IssuePreliminaryResults', 'PRELIMINARY_RESULTS'],
    ['CertifyFinalResults', 'FINAL_RESULTS'],
    ['RecordFinalsDeclaration', 'FINALS_DECLARATION'],
  ]) {
    const request = command(operation);
    const { candidateId, candidateDigest } = request.payload;
    const stored = { candidateId, candidateDigest, workspaceId: request.workspaceId, publicationPurpose };
    assert.equal(candidateMatchesPublication(request, stored), true);
    for (const change of [
      { publicationPurpose: 'LIVE_INFORMATION' },
      { candidateId: request.targetId },
      { candidateDigest: 'different' },
      { workspaceId: request.targetId },
    ]) {
      assert.equal(candidateMatchesPublication(request, { ...stored, ...change }), false);
    }
  }
});
