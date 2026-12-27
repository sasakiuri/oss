// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { checkFeeResolutions, chooseFeePolicy } from '../src/records/authority/fee-policy-conflict.mjs';

import { fixtureTime, setup } from './support/deliberation.mjs';

test('a fee decision must be issued by the observation time and within the historical appointment', (t) => {
  const { db, workspace, scope, appointments, register, policy, evidence } = setup(t);
  const { appointmentId, personId } = appointments[0];
  const validFrom = '2026-11-30T23:59:59.9999Z';
  register({ ...appointments[0], generation: '1', validFrom, eligibleFunctions: ['ResolveFeePolicyConflict'] });
  const authorityRule = { ...policy.ruleRefs[0], verification: 'EVENT_ADOPTED', clause: 'Fees' };
  const manifest = { scope, documents: [authorityRule] };
  const feePolicies = ['3000', '5000'].map((liabilityMinorUnits) => ({
    scope,
    liabilityMinorUnits,
    policyId: randomUUID(),
    currency: 'JPY',
    caseKind: 'GENERAL_PROTEST',
    ruleRefs: [authorityRule],
  }));
  const check = (decidedAt) => {
    const resolution = {
      resolutionId: randomUUID(),
      personId,
      appointmentId,
      generation: '1',
      scope,
      authorityRule,
      decidedAt,
      reason: 'Adopted fee schedule',
      competingPolicyDigests: feePolicies.map(digest),
      selectedPolicyId: feePolicies[0].policyId,
      decisionEvidence: evidence,
    };
    const attestations = [{ feeResolutionDigests: [digest(resolution)], evidenceRefs: [evidence] }];
    checkFeeResolutions(
      db,
      workspace,
      manifest,
      { feePolicies, feeConflictResolutions: [resolution] },
      attestations,
      fixtureTime,
    );
  };
  assert.throws(() => check('2026-11-30T23:59:59.99989Z'), { code: 'HISTORICAL_AUTHORITY_UNCONFIRMED' });
  assert.doesNotThrow(() => check(validFrom));
  assert.doesNotThrow(() => check('2026-12-01T00:00:00.0000Z'));
  assert.throws(() => check('2026-12-01T00:00:00.00001Z'), { code: 'FEE_RESOLUTION_NOT_ISSUED' });
});

test('a fee ruling must cover the filing and every competing schedule in the same adopted edition', () => {
  const scope = { meetId: randomUUID(), coverage: 'MEET', eventIds: [], cellIds: [], roundIds: [], attemptIds: [] };
  const eventScope = { ...scope, coverage: 'EVENTS', eventIds: [randomUUID()] };
  const manifest = { manifestId: randomUUID(), revision: '1' };
  const fees = ['3000', '5000'].map((liabilityMinorUnits) => ({ policyId: randomUUID(), scope, liabilityMinorUnits }));
  const decision = {
    resolutionId: randomUUID(),
    scope: eventScope,
    competingPolicyDigests: fees.map(digest),
    selectedPolicyId: fees[1].policyId,
  };
  const book = (resolutions) => fees.map((fee) => ({ manifest, fee, bundle: { feeConflictResolutions: resolutions } }));
  const choose = (matches, filingScope = eventScope) => chooseFeePolicy(matches, filingScope, fees[1].policyId);
  assert.throws(() => choose(book([])), { code: 'FEE_POLICY_CONFLICT' });
  assert.throws(() => choose(book([decision]), scope), { code: 'FEE_POLICY_CONFLICT' });
  assert.equal(choose(book([decision])).resolutionId, decision.resolutionId);
  assert.throws(() => choose(book([decision, { ...decision, resolutionId: randomUUID() }])), {
    code: 'FEE_POLICY_CONFLICT',
  });
  const changed = book([decision]);
  changed[0].fee = { ...changed[0].fee, liabilityMinorUnits: '6000' };
  assert.throws(() => choose(changed), { code: 'FEE_POLICY_CONFLICT' });
  const other = book([decision]);
  other[0].manifest = { manifestId: randomUUID(), revision: '1' };
  assert.throws(() => choose(other), { code: 'FEE_POLICY_CONFLICT' });
});
