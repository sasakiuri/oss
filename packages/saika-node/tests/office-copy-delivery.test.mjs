// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { validateRecord } from '../src/wire.mjs';

const sample = (op) => structuredClone(fixtures.find((f) => f.operation === op).value.payload);
const { proposal } = sample('DraftDecision');
const rule = { ...proposal.ruleRefs[0], verification: 'EVENT_ADOPTED' };
const change = {
  fromDesk: 'Main records office',
  toDesk: 'Archive counter',
  ruleRef: rule,
  validFrom: '2026-12-01T12:00:00Z',
  validUntil: '2026-12-01T18:00:00Z',
  impact: 'The reporting party must collect the requested duplicate at the archive counter.',
  recheckCondition: 'Recheck with the office if the archive counter closes early.',
};
const seal = (details) => ({ ...details, changeDigest: digest({ scope: proposal.scope, ...details }) });
const effect = {
  effectId: proposal.effects[0].effectId,
  target: { ...proposal.affectedTargets[0], targetId: proposal.caseId, targetKind: 'PROCEDURE' },
  kind: 'MANUAL_OUTCOME_ONLY',
  payload: {
    description: 'Temporary collection point for this paper copy.',
    evidenceRefs: [],
    automaticApplication: false,
    officeCopyDelivery: seal(change),
  },
};

test('a manual decision preserves an exact, bounded office copy delivery change', () => {
  assert.deepEqual(validateRecord('DecisionEffect', effect), effect);
  const invalid = structuredClone(effect);
  invalid.payload.officeCopyDelivery.script = 'unsupported field';
  assert.throws(() => validateRecord('DecisionEffect', invalid));
});

test('copy delivery needs the exact adopted grant, scoped digest and an unexpired change', async () => {
  const { checkOfficeCopyDelivery } = await import('../src/records/procedures/office-copy-delivery.mjs');
  const manifest = { documents: [rule] },
    policy = { officeCopyDeliveryRule: rule, ruleRefs: [rule] };
  const proposed = { ...proposal, affectedTargets: [effect.target], ruleRefs: [rule], effects: [effect] };
  const start = Date.parse(change.validFrom),
    end = Date.parse(change.validUntil);
  const check = (p = proposed, authority = policy, adoption = manifest, now = start) =>
    checkOfficeCopyDelivery(p, authority, adoption, now, []);
  check();
  assert.throws(() => check(proposed, { ...policy, officeCopyDeliveryRule: undefined }));
  assert.throws(() => check(proposed, policy, { documents: [] }));
  assert.throws(() => check({ ...proposed, ruleRefs: [{ ...rule, clause: 'Other provision' }] }));
  assert.throws(() => check({ ...proposed, effects: [effect, effect] }));
  assert.throws(() =>
    check({ ...proposed, effects: [{ ...effect, target: { ...effect.target, targetId: proposal.proposalId } }] }),
  );
  assert.throws(() => check({ ...proposed, scope: { ...proposal.scope, meetId: proposal.proposalId } }));
  assert.throws(() => check(proposed, policy, manifest, end));
  for (const changed of [
    { ...change, recheckCondition: ' ' },
    { ...change, toDesk: change.fromDesk },
    { ...change, validFrom: change.validUntil },
  ]) {
    assert.throws(() =>
      check({
        ...proposed,
        effects: [{ ...effect, payload: { ...effect.payload, officeCopyDelivery: seal(changed) } }],
      }),
    );
  }
});

test('the desk evaluates the start, receipt, review and exact expiry independently', async () => {
  const { officeCopyDeliveryState } = await import('../src/records/procedures/office-copy-delivery.mjs');
  const status = {
    decisionId: 'same',
    currentHeadId: 'same',
    reviewStatus: 'CURRENT',
    stayedEffectIds: [],
    noticeState: 'RECIPIENTS_CONFIRMED',
  };
  const from = Date.parse(change.validFrom),
    until = Date.parse(change.validUntil);
  assert.equal(officeCopyDeliveryState(change, status, from - 1), 'SCHEDULED');
  assert.equal(
    officeCopyDeliveryState(change, { ...status, noticeState: 'PARTIALLY_RECEIVED' }, from),
    'AWAITING_NOTICE',
  );
  assert.equal(officeCopyDeliveryState(change, status, from), 'WITHIN_APPROVED_PERIOD');
  assert.equal(officeCopyDeliveryState(change, { ...status, stayedEffectIds: ['held'] }, until - 1), 'REVIEW_REQUIRED');
  assert.equal(officeCopyDeliveryState(change, status, until), 'EXPIRED');
});

test('a served conditional collection point stays on hold until the office inspection is verified', async () => {
  const { officeCopyDeliveryState } = await import('../src/records/procedures/office-copy-delivery.mjs');
  const from = Date.parse(change.validFrom);
  const correction = { dueAt: new Date(from + 60000).toISOString() };
  const conditional = { ...change, correction };
  const status = {
    decisionId: 'd',
    currentHeadId: 'd',
    reviewStatus: 'CURRENT',
    stayedEffectIds: [],
    noticeState: 'RECIPIENTS_CONFIRMED',
  };
  assert.equal(officeCopyDeliveryState(conditional, status, from), 'CORRECTION_REQUIRED');
  assert.equal(officeCopyDeliveryState(conditional, status, from + 60001), 'CORRECTION_OVERDUE');
  assert.equal(officeCopyDeliveryState(conditional, status, from + 5000, from + 4000), 'WITHIN_APPROVED_PERIOD');
  assert.equal(officeCopyDeliveryState(conditional, status, from + 3000, from + 4000), 'CORRECTION_REQUIRED');
});
