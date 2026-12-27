// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  candidateQuery,
  expectedCoverageId,
  recordingIntervalQuery,
  reportScope,
  resourcePageQuery,
} from '../src/http/queries.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const invalidRecord = { status: 422, code: 'INVALID_RECORD' };

test('a candidate needs exactly one purpose and coverage before the scope identifier is checked', () => {
  const query = new URLSearchParams({ caseCoverageId: other, purpose: 'FINAL_RESULTS' });
  assert.deepEqual(candidateQuery(query, id), { scopeId: id, purpose: 'FINAL_RESULTS', coverageId: other });
  query.append('caseCoverageId', other);
  assert.throws(() => candidateQuery(query, 'bad'), { status: 400, code: 'INVALID_CANDIDATE_SOURCE_QUERY' });
});

test('receipt coverage accepts an absent identifier but rejects duplicate, unknown and empty values', () => {
  const query = new URLSearchParams();
  assert.equal(expectedCoverageId(query), undefined);
  query.set('caseCoverageId', id);
  assert.equal(expectedCoverageId(query), id);
  query.append('caseCoverageId', other);
  const invalidQuery = { status: 400, code: 'INVALID_COVERAGE_QUERY' };
  assert.throws(() => expectedCoverageId(query), invalidQuery);
  assert.throws(() => expectedCoverageId(new URLSearchParams('other=1')), invalidQuery);
  assert.throws(() => expectedCoverageId(new URLSearchParams('caseCoverageId=')), invalidRecord);
});

test('report scope distinguishes missing, malformed and well-formed but invalid JSON', () => {
  assert.equal(reportScope(new URLSearchParams()), undefined);
  assert.throws(() => reportScope(new URLSearchParams({ scope: '{' })), { status: 400, code: 'INVALID_SCOPE' });
  assert.throws(() => reportScope(new URLSearchParams({ scope: '{}' })), invalidRecord);
  const scope = { meetId: id, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  assert.deepEqual(reportScope(new URLSearchParams({ scope: JSON.stringify(scope) })), scope);
});

test('a clock reading has no interval and a complete interval preserves the exact drift counter', () => {
  assert.equal(recordingIntervalQuery(new URLSearchParams()), undefined);
  const query = new URLSearchParams({ until: id });
  assert.throws(() => recordingIntervalQuery(query), { status: 400, code: 'INVALID_RECEIPT_CLOCK_QUERY' });
  const drift = '9223372036854775807';
  query.set('maxDriftMs', drift);
  assert.deepEqual(recordingIntervalQuery(query), { until: id, drift });
  query.set('maxDriftMs', '9223372036854775808');
  assert.throws(() => recordingIntervalQuery(query), invalidRecord);
});

test('resource pages retain the first limit and restrict case filtering to supported resources', () => {
  assert.deepEqual(resourcePageQuery(new URLSearchParams(), undefined), { after: null, limit: 64, caseId: null });
  const query = new URLSearchParams({ limit: '128', after: other, caseId: id });
  query.append('limit', '129');
  assert.deepEqual(resourcePageQuery(query, true), { after: other, limit: 128, caseId: id });
  assert.throws(() => resourcePageQuery(query, false), { status: 400, code: 'INVALID_CASE_FILTER' });
  for (const value of ['0', '01', '129']) {
    query.set('limit', value);
    assert.throws(() => resourcePageQuery(query, false), { status: 400, code: 'INVALID_LIMIT' });
  }
  query.set('revision', '1');
  assert.throws(() => resourcePageQuery(query, false), { status: 400, code: 'INVALID_REVISION' });
  query.set('deskActions', '1');
  assert.throws(() => resourcePageQuery(query, false), { status: 400, code: 'INVALID_CASE_DESK_QUERY' });
});
