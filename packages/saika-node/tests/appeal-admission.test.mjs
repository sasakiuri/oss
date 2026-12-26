// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkAdmissionReview } from '../src/records/procedures/appeal-admission.mjs';

test('ordinary admission binds the filer and every applicable rule to the frozen exhibits', () => {
  const current = { caseId: 'appeal', reportedByRef: 'appellant', representation: null };
  const appeal = {
    sourceCurrent: true,
    standing: ['ATHLETE'],
    source: { deadlinePolicy: { policyId: 'deadline' } },
    feePolicyRef: 'fee',
  };
  const review = {
    appellantRef: 'appellant',
    standingCategory: 'ATHLETE',
    standingEvidenceDigest: 'registration',
    deadlinePolicyId: 'deadline',
    deadlineEvidenceDigest: 'service',
    feePolicyId: 'fee',
    feeEvidenceDigest: 'cashier',
  };
  const payload = { caseId: 'appeal', status: 'ADMISSIBLE', deadlineDispositionId: null, admissionReview: review };
  const frozen = new Set(['registration', 'service', 'cashier']);
  const check = (details = review, basis = appeal, filing = current) =>
    checkAdmissionReview({ ...payload, admissionReview: details }, filing, basis, (hash) => frozen.has(hash));
  check();
  assert.throws(() => check(review, { ...appeal, sourceCurrent: false }), { code: 'APPEAL_TARGET_REVIEW_REQUIRED' });
  for (const change of [
    { appellantRef: 'someone else' },
    { standingCategory: 'OTHER_RULE_AUTHORIZED' },
    { standingEvidenceDigest: 'unfiled' },
    { deadlineEvidenceDigest: null },
    { deadlinePolicyId: 'newer policy' },
    { feeEvidenceDigest: null },
    { feePolicyId: 'other fee' },
  ])
    assert.throws(() => check({ ...review, ...change }), { code: 'APPEAL_ADMISSION_EVIDENCE_REQUIRED' });
  const representative = { ...review, appellantRef: 'representative', standingCategory: 'TEAM_REPRESENTATIVE' };
  const teamAppeal = { ...appeal, standing: ['TEAM_REPRESENTATIVE'] };
  assert.throws(() => check(representative, teamAppeal), { code: 'APPEAL_ADMISSION_EVIDENCE_REQUIRED' });
  check(representative, teamAppeal, { ...current, representation: { representativeRef: 'representative' } });
  const noCharges = { ...appeal, feePolicyRef: null };
  assert.throws(() => check(review, noCharges), { code: 'APPEAL_ADMISSION_EVIDENCE_REQUIRED' });
  check({ ...review, feePolicyId: null, feeEvidenceDigest: null }, noCharges);
});
