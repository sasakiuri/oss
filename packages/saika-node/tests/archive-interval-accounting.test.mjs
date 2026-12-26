// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { inspectIntervalAccounting } from '../src/records/archive/archive-interval-accounting.mjs';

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
  const adjacentCredit = { ...elapsed, fromMs: '200', basisDigest: 'clerk statement' };
  const sharedBasis = { ...extra, documentDigest: 'allowance', basisDigest: adjacentCredit.basisDigest };
  const report = inspectIntervalAccounting([freeze, adjacentCredit, sharedBasis]);
  assert.equal(report.state, 'ADDITIONAL_BASIS_REQUIRED');
  assert.deepEqual(report.unsupportedAllowances, ['allowance']);
  assert.equal(inspectIntervalAccounting([freeze, adjacentCredit, extra]).state, 'NO_OVERLAP_IN_FILED_PAPERS');
  assert.equal(
    inspectIntervalAccounting([elapsed, { ...elapsed, documentDigest: 'second' }]).state,
    'OVERLAPPING_CREDIT',
  );
  assert.throws(() => inspectIntervalAccounting([{ ...freeze, untilMs: '100' }]), /Invalid filed interval/);
});

test('the interval balance counts each frozen portion once and accounts for every filed credit', () => {
  const offset = 9007199254740993n;
  const range = (paper, from, until) => ({
    ...paper,
    documentDigest: paper.documentDigest + from,
    fromMs: String(offset + BigInt(from)),
    untilMs: String(offset + BigInt(until)),
  });
  const allowance = { ...elapsed, kind: 'SEPARATE_ALLOWANCE', basisDigest: 'separate' };
  const papers = [
    range(elapsed, 175, 275),
    range(freeze, 120, 180),
    range(allowance, 150, 250),
    range(freeze, 100, 200),
    range(elapsed, 150, 250),
  ];
  const report = inspectIntervalAccounting(papers);
  assert.equal(report.state, 'OVERLAPPING_CREDIT');
  assert.deepEqual(report.balance, {
    documentedFreezeMs: '100',
    filedElapsedCreditMs: '200',
    uniqueElapsedOutsideFreezeMs: '75',
    duplicateElapsedCreditMs: '125',
  });
  assert.deepEqual(inspectIntervalAccounting([range(freeze, 100, 120), range(elapsed, 130, 150)]).balance, {
    documentedFreezeMs: '20',
    filedElapsedCreditMs: '20',
    uniqueElapsedOutsideFreezeMs: '20',
    duplicateElapsedCreditMs: '0',
  });
  assert.equal(inspectIntervalAccounting([]).balance, null);
  assert.equal(inspectIntervalAccounting([freeze, { ...elapsed, intervalDigest: 'other' }]).balance, null);
});
