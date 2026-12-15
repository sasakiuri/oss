// SPDX-License-Identifier: MIT
// Characterizes which check answers first on each HTTP route: the route's permission, query validation,
// identifier validation or the store lookup. Routes gated by permission answer 404 NOT_FOUND to other
// permissions before validating identifiers. Venue entries, decision entry order, venue results and command
// results check access in the store, so any permission sees identifier and query errors first.
// Each row is [permission, path below /api/v3, expected "status CODE"]. `{bad}` is an invalid identifier,
// `{id}` an unknown UUID and `{digest}` an unknown SHA-256 digest.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { startTestNode } from './support/node-harness.mjs';
import { prepareRecordsOffice } from './support/records-office.mjs';

const reads = [
  ['publication-reader', '/publications/{bad}/status', '422 INVALID_RECORD'],
  ['publication-reader', '/publications/{id}/status', '404 NOT_FOUND'],
  [
    'candidate-preparer',
    '/result-scopes/{bad}/candidate-sources?purpose=LIVE_INFORMATION&caseCoverageId={bad}',
    '422 INVALID_RECORD',
  ],
  [
    'publication-reader',
    '/result-scopes/{bad}/candidate-sources?purpose=LIVE_INFORMATION&caseCoverageId={bad}',
    '404 NOT_FOUND',
  ],
  [
    'candidate-preparer',
    '/result-scopes/{id}/candidate-sources?purpose=LIVE_INFORMATION&caseCoverageId={id}',
    '404 NOT_FOUND',
  ],
  ['candidate-preparer', '/result-scopes/{bad}/candidate-sources', '400 INVALID_CANDIDATE_SOURCE_QUERY'],
  ['publication-reader', '/result-scopes/{bad}/candidate-sources', '404 NOT_FOUND'],
  ['candidate-preparer', '/result-scopes/{id}/candidate-sources', '400 INVALID_CANDIDATE_SOURCE_QUERY'],
  [
    'candidate-preparer',
    '/result-scopes/{bad}/candidate-input?purpose=LIVE_INFORMATION&caseCoverageId={bad}',
    '422 INVALID_RECORD',
  ],
  [
    'publication-reader',
    '/result-scopes/{bad}/candidate-input?purpose=LIVE_INFORMATION&caseCoverageId={bad}',
    '404 NOT_FOUND',
  ],
  [
    'candidate-preparer',
    '/result-scopes/{id}/candidate-input?purpose=LIVE_INFORMATION&caseCoverageId={id}',
    '404 NOT_FOUND',
  ],
  ['candidate-preparer', '/resources/venue-submissions/{bad}/entries/{bad}', '422 INVALID_RECORD'],
  ['venue-result-submitter', '/resources/venue-submissions/{bad}/entries/{bad}', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/venue-submissions/{bad}/entries/{bad}', '422 INVALID_RECORD'],
  ['candidate-preparer', '/resources/venue-submissions/{id}/entries/{id}', '404 NOT_FOUND'],
  ['venue-result-submitter', '/resources/venue-submissions/{id}/entries/{id}', '404 NOT_FOUND'],
  ['candidate-preparer', '/resources/venue-submissions/{bad}/entries/{bad}?x=1', '400 INVALID_VENUE_ENTRY_QUERY'],
  ['publication-reader', '/resources/venue-submissions/{bad}/entries/{bad}?x=1', '400 INVALID_VENUE_ENTRY_QUERY'],
  ['candidate-preparer', '/resources/venue-submissions/{id}/entries/{id}?x=1', '400 INVALID_VENUE_ENTRY_QUERY'],
  ['procedure-official', '/resources/decisions/{bad}/entry-order?entryId={bad}', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/decisions/{bad}/entry-order?entryId={bad}', '422 INVALID_RECORD'],
  ['procedure-official', '/resources/decisions/{id}/entry-order?entryId={id}', '404 NOT_FOUND'],
  ['procedure-official', '/resources/decisions/{bad}/entry-order', '400 INVALID_ENTRY_ORDER_QUERY'],
  ['publication-reader', '/resources/decisions/{bad}/entry-order', '400 INVALID_ENTRY_ORDER_QUERY'],
  ['procedure-official', '/resources/decisions/{id}/entry-order', '400 INVALID_ENTRY_ORDER_QUERY'],
  ['candidate-preparer', '/result-scopes/{bad}/venue-results', '422 INVALID_RECORD'],
  ['venue-result-submitter', '/result-scopes/{bad}/venue-results', '422 INVALID_RECORD'],
  ['publication-reader', '/result-scopes/{bad}/venue-results', '422 INVALID_RECORD'],
  ['candidate-preparer', '/result-scopes/{id}/venue-results', '404 NOT_FOUND'],
  ['venue-result-submitter', '/result-scopes/{id}/venue-results', '404 NOT_FOUND'],
  ['candidate-preparer', '/result-scopes/{bad}/receipt-coverage', '422 INVALID_RECORD'],
  ['publication-reader', '/result-scopes/{bad}/receipt-coverage', '404 NOT_FOUND'],
  ['candidate-preparer', '/result-scopes/{id}/receipt-coverage', '404 NOT_FOUND'],
  ['candidate-preparer', '/result-scopes/{bad}/receipt-coverage?other=1', '400 INVALID_COVERAGE_QUERY'],
  ['publication-reader', '/result-scopes/{bad}/receipt-coverage?other=1', '404 NOT_FOUND'],
  ['candidate-preparer', '/result-scopes/{id}/receipt-coverage?other=1', '400 INVALID_COVERAGE_QUERY'],
  ['authority-registrar', '/receipt-coverage-inputs/{bad}', '422 INVALID_RECORD'],
  ['publication-reader', '/receipt-coverage-inputs/{bad}', '404 NOT_FOUND'],
  ['authority-registrar', '/receipt-coverage-inputs/{digest}', '409 RECEIPT_DESK_REGISTER_UNAVAILABLE'],
  ['authority-registrar', '/resources/case-coverages/{bad}/review', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/case-coverages/{bad}/review', '404 NOT_FOUND'],
  ['authority-registrar', '/resources/case-coverages/{id}/review', '404 NOT_FOUND'],
  ['report-official', '/report-inputs/{bad}', '422 INVALID_RECORD'],
  ['publication-reader', '/report-inputs/{bad}', '404 NOT_FOUND'],
  ['report-official', '/report-inputs/{id}', '409 REPORT_POLICY_UNAVAILABLE'],
  ['report-official', '/report-inputs/{bad}?scope=%7B', '400 INVALID_SCOPE'],
  ['publication-reader', '/report-inputs/{bad}?scope=%7B', '404 NOT_FOUND'],
  ['report-official', '/report-inputs/{id}?scope=%7B', '400 INVALID_SCOPE'],
  ['result-reviewer', '/resources/result-candidates/{bad}/document', '422 INVALID_RECORD'],
  ['result-publisher', '/resources/result-candidates/{bad}/document', '422 INVALID_RECORD'],
  ['candidate-preparer', '/resources/result-candidates/{bad}/document', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/result-candidates/{bad}/document', '404 NOT_FOUND'],
  ['result-reviewer', '/resources/result-candidates/{id}/document', '404 NOT_FOUND'],
  ['result-publisher', '/resources/result-candidates/{id}/document', '404 NOT_FOUND'],
  ['candidate-preparer', '/resources/result-candidates/{id}/document', '404 NOT_FOUND'],
  ['venue-result-submitter', '/resources/jobs/{bad}/archived-input', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/jobs/{bad}/archived-input', '404 NOT_FOUND'],
  ['venue-result-submitter', '/resources/jobs/{id}/archived-input', '404 NOT_FOUND'],
  ['candidate-preparer', '/resources/jobs/{bad}/queue', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/jobs/{bad}/queue', '404 NOT_FOUND'],
  ['candidate-preparer', '/resources/jobs/{id}/queue', '404 NOT_FOUND'],
  ['candidate-preparer', '/resources/jobs/{bad}/progress', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/jobs/{bad}/progress', '404 NOT_FOUND'],
  ['candidate-preparer', '/resources/jobs/{id}/progress', '404 NOT_FOUND'],
  ['report-official', '/resources/officials-reports/{bad}/document', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/officials-reports/{bad}/document', '404 NOT_FOUND'],
  ['report-official', '/resources/officials-reports/{id}/document', '404 NOT_FOUND'],
  ['authority-registrar', '/resources/appointments/{bad}/athlete-review', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/appointments/{bad}/athlete-review', '404 NOT_FOUND'],
  ['authority-registrar', '/resources/appointments/{id}/athlete-review', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{bad}/recording-clock', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/cases/{bad}/recording-clock', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{id}/recording-clock', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{bad}/recording-clock?until={bad}', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/cases/{bad}/recording-clock?until={bad}', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{id}/recording-clock?until={id}', '400 INVALID_RECEIPT_CLOCK_QUERY'],
  ['case-clerk', '/resources/cases/{bad}/roster-ruling', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/cases/{bad}/roster-ruling', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{id}/roster-ruling', '404 NOT_FOUND'],
  ['schedule-organizer', '/resources/runs/{bad}/collection', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/runs/{bad}/collection', '404 NOT_FOUND'],
  ['schedule-organizer', '/resources/runs/{id}/collection', '404 NOT_FOUND'],
  ['venue-result-submitter', '/resources/ledger-outcomes/{bad}/recovery-request', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/ledger-outcomes/{bad}/recovery-request', '404 NOT_FOUND'],
  ['venue-result-submitter', '/resources/ledger-outcomes/{id}/recovery-request', '404 NOT_FOUND'],
  ['case-clerk', '/commands/{bad}', '422 INVALID_RECORD'],
  ['publication-reader', '/commands/{bad}', '422 INVALID_RECORD'],
  ['case-clerk', '/commands/{id}', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases', '200'],
  ['procedure-official', '/resources/cases', '200'],
  ['publication-reader', '/resources/cases', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{bad}', '422 INVALID_RECORD'],
  ['procedure-official', '/resources/cases/{bad}', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/cases/{bad}', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{id}', '404 NOT_FOUND'],
  ['procedure-official', '/resources/cases/{id}', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{bad}?deskActions=1', '403 MANDATE_REQUIRED'],
  ['procedure-official', '/resources/cases/{bad}?deskActions=1', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/cases/{bad}?deskActions=1', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{id}?deskActions=1', '403 MANDATE_REQUIRED'],
  ['procedure-official', '/resources/cases/{id}?deskActions=1', '404 NOT_FOUND'],
  ['procedure-official', '/resources/cases?deskActions=1', '400 INVALID_CASE_DESK_QUERY'],
  ['publication-reader', '/resources/cases?deskActions=1', '404 NOT_FOUND'],
  ['procedure-official', '/resources/cases/{bad}?deskActions=1&revision=1', '400 INVALID_CASE_DESK_QUERY'],
  ['publication-reader', '/resources/cases/{bad}?deskActions=1&revision=1', '404 NOT_FOUND'],
  ['procedure-official', '/resources/cases/{id}?deskActions=1&revision=1', '400 INVALID_CASE_DESK_QUERY'],
  ['case-clerk', '/resources/cases/{bad}?revision=1', '422 INVALID_RECORD'],
  ['procedure-official', '/resources/cases/{bad}?revision=1', '400 INVALID_REVISION'],
  ['publication-reader', '/resources/cases/{bad}?revision=1', '404 NOT_FOUND'],
  ['case-clerk', '/resources/cases/{id}?revision=1', '404 NOT_FOUND'],
  ['procedure-official', '/resources/cases/{id}?revision=1', '400 INVALID_REVISION'],
  ['authority-registrar', '/resources/appointments/{bad}?revision=1', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/appointments/{bad}?revision=1', '404 NOT_FOUND'],
  ['authority-registrar', '/resources/appointments/{id}?revision=1', '404 NOT_FOUND'],
  ['evidence-submitter', '/resources/blob-uploads/{bad}?revision=1', '400 INVALID_REVISION'],
  ['publication-reader', '/resources/blob-uploads/{bad}?revision=1', '404 NOT_FOUND'],
  ['evidence-submitter', '/resources/blob-uploads/{id}?revision=1', '400 INVALID_REVISION'],
  ['evidence-submitter', '/resources/blob-uploads?revision=1', '400 INVALID_REVISION'],
  ['publication-reader', '/resources/blob-uploads?revision=1', '404 NOT_FOUND'],
  ['evidence-submitter', '/resources/blob-uploads?limit=0', '400 INVALID_LIMIT'],
  ['publication-reader', '/resources/blob-uploads?limit=0', '404 NOT_FOUND'],
  ['evidence-submitter', '/resources/blob-uploads?after=x', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/blob-uploads?after=x', '404 NOT_FOUND'],
  ['meeting-recorder', '/resources/technical-meetings/{bad}/minutes', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/technical-meetings/{bad}/minutes', '404 NOT_FOUND'],
  ['meeting-recorder', '/resources/technical-meetings/{id}/minutes', '404 NOT_FOUND'],
  ['evidence-custodian', '/resources/evidence-holds/{bad}/uploads/{bad}/received', '422 INVALID_RECORD'],
  ['publication-reader', '/resources/evidence-holds/{bad}/uploads/{bad}/received', '404 NOT_FOUND'],
  ['evidence-custodian', '/resources/evidence-holds/{id}/uploads/{id}/received', '404 NOT_FOUND'],
  ['case-clerk', '/blobs/{bad}', '422 INVALID_RECORD'],
  ['evidence-submitter', '/blobs/{bad}', '422 INVALID_RECORD'],
  ['publication-reader', '/blobs/{bad}', '404 NOT_FOUND'],
  ['case-clerk', '/blobs/{digest}', '404 NOT_FOUND'],
  ['evidence-submitter', '/blobs/{digest}', '404 NOT_FOUND'],
  ['evidence-submitter', '/blobs/{bad}/cases/{bad}', '422 INVALID_RECORD'],
  ['case-clerk', '/blobs/{bad}/cases/{bad}', '404 NOT_FOUND'],
  ['publication-reader', '/blobs/{bad}/cases/{bad}', '404 NOT_FOUND'],
  ['evidence-submitter', '/blobs/{digest}/cases/{id}', '404 NOT_FOUND'],
  ['case-clerk', '/blobs/{digest}/cases/{id}', '404 NOT_FOUND'],
];

async function recordsOffice(t) {
  const node = await startTestNode(t, { mode: null });
  const ledger = { ...node.config, database: join(node.dir, node.config.database) };
  const office = prepareRecordsOffice(ledger);
  Object.assign(node.config, ledger, { database: node.config.database });
  node.approve(...office.approvals);
  await node.start();
  const grant = (permission) =>
    node.saveGrants({ ...node.grant, ...office.principal, ...office.terms, grantId: randomUUID(), permission });
  return { node, office, grant };
}

test('every read route above is declared in the v3 OpenAPI contract', () => {
  const api = readFileSync(new URL(import.meta.resolve('@sasakiuri/saika-protocol/v3/contracts/openapi.yaml')), 'utf8');
  const declared = [...api.matchAll(/^  (\/\S+):$/gm)].map(
    ([, path]) => new RegExp('^' + path.replace(/\{\w+\}/g, '[^/]+') + '$'),
  );
  const undeclared = reads
    .map(([, template]) => template.split('?')[0])
    .filter((path) => !declared.some((pattern) => pattern.test(path)));
  assert.deepEqual([...new Set(undeclared)], []);
});

const answer = ({ status, body }) => (status === 200 ? '200' : `${status} ${body.code}`);

test('each read route answers its permission, query and identifier checks in the recorded order', async (t) => {
  const { node, grant } = await recordsOffice(t);
  const values = { bad: 'x', id: randomUUID(), digest: 'sha256:' + 'c'.repeat(64) };
  for (const [permission, template, expected] of reads) {
    grant(permission);
    const path = template.replace(/\{(\w+)\}/g, (_, name) => values[name]);
    assert.equal(answer(await node.call('GET', path)), expected, `${permission} GET ${template}`);
  }
});

test('authentication, methods, command bodies and uploads answer in the recorded order', async (t) => {
  const { node, office, grant } = await recordsOffice(t);
  const id = randomUUID();
  const octets = { 'content-type': 'application/octet-stream' };
  const range = { ...octets, 'content-range': 'bytes 0-1/2' };
  const json = { 'content-type': 'application/json' };
  const cases = [
    ['evidence-submitter', 'GET', '/capabilities', null, { authorization: '' }, '401 AUTHENTICATION_REQUIRED'],
    ['evidence-submitter', 'GET', '/capabilities', null, { 'if-saika-person': id }, '412 PERSON_CHANGED'],
    ['case-clerk', 'GET', '/capabilities', null, { 'if-saika-person': office.terms.personId }, '412 PERSON_CHANGED'],
    ['procedure-official', 'GET', '/capabilities', null, { 'if-saika-person': office.terms.personId }, '200'],
    ['procedure-official', 'GET', '/capabilities', null, { 'if-saika-person': id }, '412 PERSON_CHANGED'],
    ['evidence-submitter', 'GET', '/capabilities/x', null, {}, '404 NOT_FOUND'],
    ['evidence-submitter', 'DELETE', '/capabilities', null, {}, '404 NOT_FOUND'],
    ['evidence-submitter', 'GET', '/../../api/v2/capabilities', null, {}, '404 NOT_FOUND'],
    ['evidence-submitter', 'GET', '/unknown', null, {}, '404 NOT_FOUND'],
    ['meeting-recorder', 'GET', '/unknown', null, {}, '404 NOT_FOUND'],
    ['evidence-submitter', 'GET', '/resources/unknown-kind', null, {}, '404 NOT_FOUND'],
    ['procedure-official', 'GET', `/resources/cases/${id}/x`, null, {}, '404 NOT_FOUND'],
    ['evidence-submitter', 'POST', '/commands', '{}', { 'content-type': 'text/plain' }, '415 UNSUPPORTED_MEDIA_TYPE'],
    ['evidence-submitter', 'POST', '/commands/x', '{}', json, '404 NOT_FOUND'],
    ['evidence-submitter', 'POST', '/commands', '{}', json, '400 UNSUPPORTED_VERSION'],
    ['evidence-submitter', 'PUT', '/blob-uploads/x/content', 'ab', octets, '422 INVALID_RECORD'],
    ['evidence-submitter', 'PUT', '/blob-uploads/x/content', 'ab', range, '422 INVALID_RECORD'],
    ['evidence-submitter', 'PUT', `/blob-uploads/${id}/content`, 'ab', octets, '400 INVALID_CONTENT_RANGE'],
    ['evidence-submitter', 'PUT', `/blob-uploads/${id}/content`, 'ab', range, '404 NOT_FOUND'],
    ['case-clerk', 'PUT', '/blob-uploads/x/content', 'ab', range, '404 NOT_FOUND'],
  ];
  for (const [permission, method, path, body, headers, expected] of cases) {
    grant(permission);
    assert.equal(answer(await node.call(method, path, body, headers)), expected, `${permission} ${method} ${path}`);
  }
});
