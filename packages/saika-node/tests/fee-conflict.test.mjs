// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { chooseFeePolicy } from '../src/records/authority/fee-policy-conflict.mjs';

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
