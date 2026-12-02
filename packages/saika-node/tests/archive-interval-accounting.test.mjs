// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectIntervalAccounting } from '../src/archive-interval-accounting.mjs';

const freeze = {
  documentDigest: 'freeze',
  intervalDigest: 'base',
  basisDigest: 'base',
  kind: 'DOCUMENTED_FREEZE',
  fromMs: '100',
  untilMs: '200',
};
const elapsed = { ...freeze, documentDigest: 'elapsed', kind: 'ELAPSED_CREDIT', fromMs: '170', untilMs: '230' };

test('only the intersecting part of a frozen interval conflicts with compensation', () => {
  assert.deepEqual(inspectIntervalAccounting([freeze, elapsed]).overlaps, [
    { first: 'freeze', second: 'elapsed', fromMs: '170', untilMs: '200' },
  ]);
  assert.equal(inspectIntervalAccounting([freeze, { ...elapsed, fromMs: '200' }]).state, 'NO_OVERLAP_IN_FILED_PAPERS');
  assert.equal(
    inspectIntervalAccounting([freeze, { ...elapsed, intervalDigest: 'different' }]).state,
    'INTERVAL_ORIGINALS_DIFFER',
  );
});

test('corroboration and independently grounded additional allowance stay separate from compensation', () => {
  const extra = { ...elapsed, kind: 'SEPARATE_ALLOWANCE', basisDigest: 'separate' };
  assert.equal(
    inspectIntervalAccounting([freeze, { ...freeze, documentDigest: 'corroboration' }, extra]).state,
    'NO_ELAPSED_CREDIT_REPORTED',
  );
  assert.equal(
    inspectIntervalAccounting([freeze, { ...extra, basisDigest: 'base' }]).state,
    'ADDITIONAL_BASIS_REQUIRED',
  );
  assert.equal(
    inspectIntervalAccounting([elapsed, { ...elapsed, documentDigest: 'second' }]).state,
    'OVERLAPPING_CREDIT',
  );
  assert.throws(() => inspectIntervalAccounting([{ ...freeze, untilMs: '100' }]), /Invalid filed interval/);
});
