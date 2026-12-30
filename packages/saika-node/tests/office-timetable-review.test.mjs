// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyOrdinaryOfficeFiling } from '../src/records/procedures/office-timetable-review.mjs';

test('zero padding of either wall clock cannot reverse the filing order', () => {
  const time = (digits) => '2026-12-01T12:00:00.' + digits + 'Z';
  const classify = (filing, meeting) =>
    classifyOrdinaryOfficeFiling(
      time(filing),
      {
        occurredAt: time(meeting),
        basis: 'OFFICIAL_ATTESTATION',
        uncertaintyMs: '0',
        evidenceRefs: [{}],
      },
      time('999'),
    );
  assert.equal(classify('002', '00100000000'), 'AFTER');
  assert.equal(classify('00100000000', '002'), 'BEFORE');
  assert.equal(classify('001', '00100000000'), 'UNRESOLVED');
  assert.equal(classify('002', '00100000001'), 'UNRESOLVED');
});

test('only independently attested, elapsed meeting times resolve the order of office filings', () => {
  const occurredAt = '2026-12-01T12:00:00.000Z',
    time = Date.parse(occurredAt);
  const held = { occurredAt, basis: 'OFFICIAL_ATTESTATION', uncertaintyMs: '20', evidenceRefs: [{}] };
  const classify = (ms, fact = held, recorded = time + 100) =>
    classifyOrdinaryOfficeFiling(new Date(time + ms).toISOString(), fact, new Date(recorded).toISOString());
  assert.equal(classify(-21), 'BEFORE');
  assert.equal(classify(21), 'AFTER');
  for (const ms of [-20, 0, 20]) assert.equal(classify(ms), 'UNRESOLVED');
  for (const fact of [
    { ...held, uncertaintyMs: null },
    { ...held, uncertaintyMs: '-1' },
    { ...held, occurredAt: null },
    { ...held, basis: 'UNKNOWN' },
    { ...held, evidenceRefs: [] },
    { ...held, uncertaintyMs: '9223372036854775807' },
  ])
    assert.equal(classify(21, fact), 'UNRESOLVED');
  assert.equal(classify(21, held, time - 21), 'UNRESOLVED');
  assert.equal(classify(0, { ...held, occurredAt: '2026-12-01T11:59:59.9999Z', uncertaintyMs: '0' }), 'UNRESOLVED');
});

test('minutes recorded before the earliest possible meeting instant cannot establish filing order', () => {
  const held = {
    occurredAt: '2026-12-01T12:00:00.0201Z',
    uncertaintyMs: '20',
    basis: 'OFFICIAL_ATTESTATION',
    evidenceRefs: [{}],
  };
  for (const [filing, order] of [
    ['2026-12-01T11:59:59Z', 'BEFORE'],
    ['2026-12-01T12:00:01Z', 'AFTER'],
  ]) {
    assert.equal(classifyOrdinaryOfficeFiling(filing, held, '2026-12-01T12:00:00.000Z'), 'UNRESOLVED');
    assert.equal(classifyOrdinaryOfficeFiling(filing, held, '2026-12-01T12:00:00.00010Z'), order);
  }
});
