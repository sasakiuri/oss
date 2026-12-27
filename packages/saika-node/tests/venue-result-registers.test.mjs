// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { migrateLedger } from '../src/ledger/schema.mjs';
import { authorityPayloadDigest as digest, receiptScopeKey } from '../src/procedure-validation.mjs';
import { VenueResults } from '../src/records/results/venue-results.mjs';

const hash = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const venue = (...entryIds) => ({ venueId: randomUUID(), sourceEpoch: randomUUID(), entryIds });
const dependency = (kind) => ({ kind, id: randomUUID(), revision: '1', digest: digest(kind) });

function register(...venues) {
  return {
    scopeId: randomUUID(),
    scope: { meetId: randomUUID(), coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] },
    ruleDependencies: [dependency('RULE'), dependency('ENGINE')],
    venues,
  };
}

test('registers preserve the filed digest across entry, venue and dependency order', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const first = venue(randomUUID(), randomUUID());
  const second = venue(randomUUID());
  const source = register(first, second);
  const {
    scopeId,
    scope,
    ruleDependencies: [rule, engine],
  } = source;
  const load = (changes = {}) =>
    new VenueResults(db, {
      config: { meetId: scope.meetId, venueResultRegisters: [{ ...source, ...changes }] },
      blobs: {},
    }).plans.get(scopeId);
  const expected = digest({
    scopeId,
    scopeDigest: receiptScopeKey(scope),
    basis: [engine, rule],
    venues: source.venues
      .map(({ venueId, sourceEpoch, entryIds }) => ({
        venueId,
        sourceEpoch,
        entryDigest: hash(JSON.stringify(entryIds.toSorted())),
      }))
      .sort((a, b) => (a.venueId < b.venueId ? -1 : 1)),
  });
  assert.equal(load().registerDigest, expected);
  assert.equal(
    load({
      venues: [second, { ...first, entryIds: first.entryIds.toReversed() }],
      ruleDependencies: [engine, rule],
    }).registerDigest,
    expected,
  );
  assert.throws(() => load({ ruleDependencies: [engine] }), { code: 'VENUE_RULE_MANIFEST_REQUIRED' });
  assert.throws(() => load({ ruleDependencies: [rule, { ...rule, revision: '2' }] }), { code: 'DUPLICATE_RULE_BASIS' });
  assert.throws(() => load({ ruleDependencies: [rule, dependency('ROSTER')] }), { code: 'INVALID_RULE_BASIS' });
  assert.throws(() => load({ venues: [first, { ...second, venueId: first.venueId }] }), {
    code: 'DUPLICATE_RESULT_VENUE',
  });
  assert.throws(() => load({ venues: [first, venue(first.entryIds[0])] }), {
    code: 'CONFLICTING_VENUE_ENTRY_ASSIGNMENT',
  });
});

test('an entry decision must resolve to exactly one registered owner, epoch and scope', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateLedger(db);
  const workspaceId = randomUUID();
  const resultOwner = { nodeId: randomUUID(), epoch: randomUUID() };
  const entryId = randomUUID();
  const selected = { ...venue(entryId), resultOwner };
  const source = register(venue(randomUUID()), { ...venue(randomUUID()), resultOwner }, selected);
  const { scope, scopeId } = source;
  const load = (...others) =>
    new VenueResults(db, {
      config: { workspaceId, meetId: scope.meetId, venueResultRegisters: [source, ...others] },
      blobs: {},
    });
  /** @type {import('@sasakiuri/saika-protocol/v3').AffectedTarget} */
  const target = {
    targetKind: 'ENTRY',
    targetId: entryId,
    ownerNodeId: resultOwner.nodeId,
    ownerEpoch: resultOwner.epoch,
    expectedRevision: '1',
  };
  const effectId = randomUUID();
  const ruleManifestDigest = source.ruleDependencies[0].digest;
  function resolve(store, changes = {}, bounds = scope, rule = ruleManifestDigest) {
    const subject = { ...target, ...changes };
    return store.decisionInputs({
      scope: bounds,
      ruleManifestDigest: rule,
      affectedTargets: [subject],
      effects: [{ effectId, target: subject, kind: 'SET_ENTRY_STATUS', payload: { entryId, status: 'DNS' } }],
    });
  }
  const submissionId = randomUUID();
  const head = () => ({ current: true, ruleStatus: 'MATCHED', record: { submissionId, sourceRevision: '1' } });
  const store = load();
  const reads = t.mock.method(store, 'currentHead', head);
  assert.equal(resolve(store, { ownerNodeId: randomUUID() }), null);
  assert.equal(resolve(store, { ownerEpoch: randomUUID() }), null);
  assert.equal(resolve(store, {}, { ...scope, meetId: randomUUID() }), null);
  assert.equal(resolve(store, {}, scope, source.ruleDependencies[1].digest), null);
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(resolve(store, { expectedRevision: '2' }), null);
  assert.deepEqual(resolve(store), [
    {
      effectId,
      entryId,
      scopeId,
      venueId: selected.venueId,
      sourceEpoch: selected.sourceEpoch,
      resultOwner,
      submissionId,
      resultRevisionId: null,
      ruleManifestDigest,
    },
  ]);

  const ambiguous = load({ ...source, scopeId: randomUUID() });
  const duplicateReads = t.mock.method(ambiguous, 'currentHead', head);
  assert.equal(resolve(ambiguous), null);
  assert.equal(duplicateReads.mock.callCount(), 1);
});

test('only an active register records attempt identities and advances the filed timetable', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateLedger(db);
  const workspaceId = randomUUID();
  const entryId = randomUUID();
  const source = register(venue(entryId));
  const { scope } = source;
  const { meetId } = scope;
  const slot = {
    entryId,
    personId: randomUUID(),
    attemptId: randomUUID(),
    eventId: randomUUID(),
    startsAt: '2026-12-20T09:00:00Z',
    endsAt: '2026-12-20T10:00:00Z',
  };
  const documents = new Map();
  const file = (scheduleRevision, changes = {}) => {
    const caseId = randomUUID();
    const bytes = Buffer.from(JSON.stringify({ meetId, scheduleRevision, slots: [{ ...slot, ...changes }] }));
    const documentDigest = hash(bytes);
    documents.set(documentDigest, bytes);
    const receipt = {
      scope,
      caseKind: 'SCHEDULE_VARIATION',
      evidenceRefs: [{ kind: 'DOCUMENT', digest: documentDigest }],
    };
    db.prepare(
      'INSERT INTO case_receipts(workspace,case_id,meet_id,owner,receipt_digest,record) VALUES(?,?,?,?,?,?)',
    ).run(workspaceId, caseId, meetId, randomUUID(), digest(receipt), JSON.stringify(receipt));
    return { caseId, documentDigest };
  };
  const load = (attemptTimetable, mode = 'ACTIVE', additionalRegisters = []) =>
    new VenueResults(db, {
      config: {
        mode,
        workspaceId,
        meetId,
        venueResultRegisters: [{ ...source, attemptTimetable }, ...additionalRegisters],
      },
      blobs: {
        content: (_workspace, _owner, key) => ({ size: documents.get(key).length, chunks: [documents.get(key)] }),
      },
    });
  const revisions = () =>
    db
      .prepare('SELECT revision FROM venue_attempt_timetables ORDER BY seq')
      .all()
      .map((row) => row.revision);
  const attempts = () =>
    db
      .prepare('SELECT attempt FROM venue_attempt_identities')
      .all()
      .map((row) => row.attempt);
  const original = file('3');
  assert.throws(() => load(original, 'ACTIVE', [source]), { code: 'INVALID_VENUE_RESULT_REGISTER' });
  load(original, 'REPLAY');
  assert.deepEqual(revisions(), []);
  assert.deepEqual(attempts(), []);
  load(original);
  load(original);
  assert.deepEqual(revisions(), ['3']);
  assert.deepEqual(attempts(), [slot.attemptId]);
  assert.throws(() => load(undefined), /current or a later filed attempt timetable/);
  assert.throws(() => load(file('2')), /current or a later filed attempt timetable/);
  assert.throws(
    () => load(file('3', { endsAt: '2026-12-20T10:30:00Z' })),
    /current or a later filed attempt timetable/,
  );
  assert.throws(() => load(file('4', { personId: randomUUID() })), /reassigns an existing attempt/);
  const revision = file('4');
  load(revision, 'REPLAY');
  assert.deepEqual(revisions(), ['3']);
  load(revision);
  assert.deepEqual(revisions(), ['3', '4']);
  assert.deepEqual(attempts(), [slot.attemptId]);
});
