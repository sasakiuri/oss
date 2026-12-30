// SPDX-License-Identifier: Apache-2.0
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
  const brief = seal({ ...change, validUntil: '2026-12-01T12:00:00.0001Z' });
  check({ ...proposed, effects: [{ ...effect, payload: { ...effect.payload, officeCopyDelivery: brief } }] });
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

test('draft, issuance and desk agree on the inclusive correction deadline even with padded fractions', async () => {
  const { checkOfficeCopyDelivery, officeCopyDeliveryState } =
    await import('../src/records/procedures/office-copy-delivery.mjs');
  const { checkPinnedPapers } = await import('../src/records/procedures/paper-extensions.mjs');
  const finding = { kind: 'DOCUMENT', digest: digest('finding') };
  const evidenceRefs = [finding];
  const manifest = { documents: [rule] };
  const policy = { officeCopyDeliveryRule: rule, ruleRefs: [rule] };
  const notice = { recipientsKnown: true, policy: { purpose: 'DECISION_SERVICE' } };
  const status = { decisionId: 'd', currentHeadId: 'd', reviewStatus: 'CURRENT', stayedEffectIds: [] };
  const start = Date.parse(change.validFrom);
  for (const digits of ['001', '00100000000', '00100000001']) {
    const correction = {
      dueAt: '2026-12-01T12:00:00.' + digits + 'Z',
      workOrderCaseId: 'another-case',
      findingDigest: finding.digest,
    };
    const variation = seal({ ...change, correction });
    const paper = { ...effect, payload: { ...effect.payload, evidenceRefs, officeCopyDelivery: variation } };
    const proposed = { ...proposal, affectedTargets: [paper.target], ruleRefs: [rule], effects: [paper] };
    const draft = (now) =>
      checkOfficeCopyDelivery(proposed, policy, manifest, now, [], null, 'workspace', { evidenceRefs });
    const issue = (now) => checkPinnedPapers({ clock: () => now }, proposed, notice);
    draft(start + 1);
    issue(start + 1);
    assert.equal(officeCopyDeliveryState(variation, status, start + 1), 'CORRECTION_REQUIRED');
    assert.throws(() => draft(start + 2), { code: 'OFFICE_COPY_FINDING_REQUIRED' });
    assert.throws(() => issue(start + 2), { code: 'OFFICE_COPY_CORRECTION_OVERDUE' });
    assert.equal(officeCopyDeliveryState(variation, status, start + 2), 'CORRECTION_OVERDUE');
  }
});

test('the office copy window rejects inspection evidence from after recording', async () => {
  const { verifyOfficeCopyInspection } = await import('../src/records/procedures/office-copy-delivery.mjs');
  const correction = {
    findingDigest: digest('finding'),
    dueAt: change.validUntil,
    workOrderCaseId: 'order',
    responsiblePersonId: 'clerk',
  };
  const decision = {
    recordOrigin: 'NATIVE_ISSUANCE',
    issuedAt: { recordedAt: change.validFrom },
    proposal: { scope: proposal.scope, effects: [{ payload: { officeCopyDelivery: { correction } } }] },
  };
  const completionDigest = digest('done'),
    verificationDigest = digest('verified');
  const refs = (...digests) => digests.map((hash) => ({ kind: 'DOCUMENT', digest: hash }));
  const order = {
    enteredByPersonId: 'clerk',
    scope: proposal.scope,
    enteredAt: change.validFrom,
    evidenceRefs: refs(correction.findingDigest, digest(decision), completionDigest),
  };
  const db = { prepare: () => ({ get: () => ({ owner: 'clerk', record: JSON.stringify(order) }) }) };
  const inspect = (verifiedAt) =>
    verifyOfficeCopyInspection(
      db,
      { content: () => null },
      'workspace',
      { personId: 'verifier' },
      decision,
      {
        status: 'STORED',
        evidenceRefs: refs(completionDigest, verificationDigest),
        officeCopyInspection: { verifiedByPersonId: 'verifier', verifiedAt, completionDigest, verificationDigest },
      },
      change.validFrom,
    );
  inspect(change.validFrom);
  assert.throws(() => inspect('2026-12-01T12:00:00.0001Z'), { code: 'OFFICE_COPY_CORRECTION_PROOF_REQUIRED' });
});

test('the office copy window includes its exact start and excludes its exact end', async () => {
  const { checkPinnedPapers, checkAppliedPapers } = await import('../src/records/procedures/paper-extensions.mjs');
  const brief = seal({ ...change, validFrom: '2026-12-01T12:00:00.0001Z', validUntil: '2026-12-01T12:00:00.0009Z' });
  const paper = { ...effect, payload: { ...effect.payload, officeCopyDelivery: brief } };
  const apply = (observedAt) =>
    checkAppliedPapers(
      {
        effect: paper,
        receipt: { manualReconciliation: { observedAt } },
        observed: Date.parse(observedAt),
      },
      () => true,
    );
  checkPinnedPapers(
    { clock: () => Date.parse(change.validFrom) },
    { effects: [paper] },
    {
      recipientsKnown: true,
      policy: { purpose: 'DECISION_SERVICE' },
    },
  );
  assert.throws(() => apply(change.validFrom), { code: 'OFFICE_COPY_DELIVERY_OUTSIDE_PERIOD' });
  apply(brief.validFrom);
  assert.throws(() => apply(brief.validUntil), { code: 'OFFICE_COPY_DELIVERY_OUTSIDE_PERIOD' });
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
  const later = { ...change, validFrom: '2026-12-01T12:00:00.0001Z', validUntil: '2026-12-01T18:00:00.0001Z' };
  assert.equal(officeCopyDeliveryState(later, status, from), 'SCHEDULED');
  assert.equal(officeCopyDeliveryState(later, status, until), 'WITHIN_APPROVED_PERIOD');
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
