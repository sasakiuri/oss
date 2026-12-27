// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { officialGrantTerms, roles } from '../src/app/roles.mjs';
import { effectOwnerBindings } from '../src/records/authority/effect-owners.mjs';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = { scopeId: id(1), scopeDigest: `sha256:${'a'.repeat(64)}` };
const personId = id(2);
const appointment = { appointmentId: id(3), appointmentGeneration: '0' };
const official = { ...scope, personId };

test('reviewers may omit the entire appointment, publishers must supply it', () => {
  const review = roles['result-reviewer'].terms;
  const publish = roles['result-publisher'].terms;
  assert.deepEqual(review({ permission: 'result-reviewer', ...official }), official);
  for (const partial of [{ appointmentId: id(3) }, { appointmentGeneration: '0' }]) {
    assert.throws(() => review({ permission: 'result-reviewer', ...official, ...partial }), { code: 'INVALID_RECORD' });
  }
  assert.throws(() => publish({ permission: 'result-publisher', ...official }), { code: 'INVALID_RECORD' });
  assert.deepEqual(publish({ permission: 'result-publisher', ...official, ...appointment }), {
    ...official,
    ...appointment,
  });
});

test('venue grants validate the owner before the appointment and keep the source epoch', () => {
  const terms = roles['venue-result-submitter'].terms;
  const venue = { ...scope, venueId: id(4), sourceEpoch: id(5) };
  const resultOwner = { nodeId: id(6), epoch: id(7) };
  assert.throws(() => terms({ ...venue, resultOwner: {} }), { status: 422, message: 'Invalid VenueResultOwner.' });
  for (const grant of [
    { ...venue, personId, ...appointment },
    { ...venue, resultOwner, personId, ...appointment },
  ]) {
    assert.deepEqual(terms(grant), grant);
  }
});

test('candidate preparation and clerk grants preserve the distinction between omitted and null person bindings', () => {
  const prepare = roles['candidate-preparer'].terms;
  assert.deepEqual(prepare({ ...scope, prepareCandidates: false, personId }), scope);
  assert.deepEqual(prepare({ ...scope, prepareCandidates: true }), {
    ...scope,
    prepareCandidates: true,
    personId: null,
  });
  assert.deepEqual(prepare({ ...official, prepareCandidates: true }), { ...official, prepareCandidates: true });
  assert.throws(() => prepare({ ...scope, prepareCandidates: 1 }), { status: 403, code: 'INVALID_CANDIDATE_GRANT' });
  assert.deepEqual(roles['case-clerk'].terms({}), { personId: null });
  assert.deepEqual(roles['case-clerk'].terms({ personId }), { personId });
});

test('case assignments are sorted without mutating the grant and reject duplicates before individual IDs', () => {
  const caseIds = Array.from({ length: 256 }, (_, i) => id(256 - i));
  const appointed = { personId, ...appointment };
  for (const permission of ['cashier', 'evidence-custodian', 'procedure-official']) {
    const { terms } = roles[permission];
    assert.deepEqual(terms({ ...appointed, caseIds }).caseIds, [...caseIds].sort());
    assert.equal(caseIds[0], id(256));
    for (const invalid of [null, [], [...caseIds, id(257)], ['invalid', 'invalid']]) {
      assert.throws(() => terms({ ...appointed, caseIds: invalid }), { status: 403, code: 'INVALID_CASE_ASSIGNMENT' });
    }
    assert.throws(() => terms({ ...appointed, caseIds: ['invalid'] }), { status: 422, code: 'INVALID_RECORD' });
  }
});

test('each procedure effect retains its own owner binding and refusal code', () => {
  const official = { personId, caseIds: [id(8)] };
  const owner = { nodeId: id(9), epoch: id(10) };
  assert.equal(roles['procedure-official'].terms, officialGrantTerms);
  for (const { field, invalidCode } of Object.values(effectOwnerBindings)) {
    const grant = { ...official, [field]: owner };
    assert.deepEqual(officialGrantTerms(grant), grant);
    for (const invalid of [null, { ...owner, extra: true }]) {
      assert.throws(() => officialGrantTerms({ ...grant, [field]: invalid }), { status: 403, code: invalidCode });
    }
  }
});
