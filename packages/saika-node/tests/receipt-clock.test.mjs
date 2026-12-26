// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { assessReceiptInterval, compareReceiptClocks } from '../src/records/cases/receipt-clock.mjs';

const from = {
  caseId: 'one',
  sequence: '25',
  enteredAt: '2026-12-02T15:00:00.000Z',
  sample: { clockEpoch: 'first', beforeNs: '10500000000', afterNs: '10500100000' },
};
const to = {
  caseId: 'two',
  sequence: '26',
  enteredAt: '2026-12-02T15:00:01.000Z',
  sample: { clockEpoch: 'first', beforeNs: '11500000000', afterNs: '11500200000' },
};

test('compares only samples from the same receiving clock, without using wall time as a substitute', () => {
  const compare = (a, b) => compareReceiptClocks(a, b, 10n);
  assert.deepEqual(compare(from, to), {
    state: 'SAME_EPOCH',
    elapsedNs: { minimum: '999900000', maximum: '1000200000' },
  });
  for (const delta of [-60_000, 180_000]) {
    const shifted = { ...to, enteredAt: new Date(Date.parse(to.enteredAt) + delta).toISOString() };
    assert.equal(compare(from, shifted).state, 'WALL_CLOCK_REVIEW_REQUIRED');
    assert.equal(compare(from, shifted).elapsedNs, null);
  }
  assert.equal(compare(from, { ...to, sample: { ...to.sample, clockEpoch: 'second' } }).state, 'CLOCK_EPOCH_CHANGED');
  assert.equal(compare(from, { ...to, sample: null }).state, 'CLOCK_EVIDENCE_UNAVAILABLE');
  assert.equal(compare(to, from).state, 'RECEIPT_ORDER_REVERSED');
  assert.equal(compare(from, { ...to, sample: { ...to.sample, afterNs: '1' } }).state, 'CLOCK_EVIDENCE_UNAVAILABLE');
});

test('retains a review hold for an observed clock jump even when the two endpoint clocks agree', () => {
  const end = { ...to, sequence: '27' };
  const middle = {
    sequence: '26',
    enteredAt: '2026-12-02T15:15:00.500Z',
    sample: { clockEpoch: 'first', beforeNs: '11000000000', afterNs: '11000100000' },
  };
  assert.equal(assessReceiptInterval(from, end, '10', () => []).state, 'SAME_EPOCH');
  assert.deepEqual(
    assessReceiptInterval(from, end, '10', () => [middle]),
    {
      state: 'WALL_CLOCK_REVIEW_REQUIRED',
      elapsedNs: null,
    },
  );
});
