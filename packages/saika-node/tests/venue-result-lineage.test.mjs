// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { requireVenueLineage } from '../src/records/results/venue-result-lineage.mjs';

import { wireSample } from './support/stub-office.mjs';

const latest = { submissionId: 'latest', sourceEpoch: 'current', sourceRevision: '9007199254740992' };
const next = { previousSubmissionId: 'latest', sourceEpoch: 'current', sourceRevision: '9007199254740993' };
const external = { profileDigest: 'profile', documentDigest: 'result', version: '9007199254740992' };
const unused = {
  canAttest: () => assert.fail('unexpected owner check'),
  epochRecorded: () => assert.fail('unexpected epoch lookup'),
};

test('a new source starts at revision one, links the previous submission and cannot reuse a retired epoch', () => {
  const start = { ...next, sourceEpoch: 'new', sourceRevision: '1' };
  const free = { ...unused, epochRecorded: () => false };
  requireVenueLineage(undefined, { ...start, previousSubmissionId: null }, undefined, free);
  requireVenueLineage(latest, start, external, free);
  assert.throws(() => requireVenueLineage(undefined, start, external, unused), { code: 'VENUE_LINEAGE_CHANGED' });
  assert.throws(() => requireVenueLineage(latest, { ...start, sourceRevision: '2' }, external, unused), {
    code: 'VENUE_LINEAGE_CHANGED',
  });
  assert.throws(() => requireVenueLineage(latest, start, external, { ...unused, epochRecorded: () => true }), {
    code: 'VENUE_EPOCH_RETIRED',
  });
});

test('an unchanged source needs the next exact revision even beyond the safe integer range', () => {
  requireVenueLineage(latest, next, undefined, unused);
  for (const sourceRevision of [latest.sourceRevision, '9007199254740994'])
    assert.throws(() => requireVenueLineage(latest, { ...next, sourceRevision }, undefined, unused), {
      code: 'VENUE_LINEAGE_CHANGED',
    });
});

test('the external source and its version are checked before ownership and the next source revision', () => {
  const head = { ...latest, externalResult: external, ownerAttestation: wireSample('VenueEditionAttestation') };
  const stale = { ...next, sourceRevision: '1' };
  const newer = { ...external, version: '9007199254740993' };
  for (const change of [undefined, { ...newer, profileDigest: 'other' }])
    assert.throws(() => requireVenueLineage(head, stale, change, unused), {
      code: 'EXTERNAL_RESULT_SOURCE_EPOCH_REQUIRED',
    });
  for (const version of [external.version, '9007199254740991'])
    assert.throws(() => requireVenueLineage(head, stale, { ...external, version }, unused), {
      code: 'EXTERNAL_RESULT_VERSION_STALE',
    });
  assert.throws(() => requireVenueLineage(head, stale, newer, { ...unused, canAttest: () => false }), {
    code: 'VENUE_OWNER_ATTESTATION_REQUIRED',
  });
  requireVenueLineage(head, next, newer, { ...unused, canAttest: () => true });
});
