// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID as id } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { NodeStore } from '../src/app/node-store.mjs';
import { authorityPayloadDigest as digest, receiptScopeKey } from '../src/procedure-validation.mjs';
import { candidateSources } from '../src/records/results/candidate-sources.mjs';

import { workDirectory } from './support/work-dir.mjs';

/** @param {import('node:test').TestContext} t */
function venueMeet(t, sizes = [2, 1]) {
  const directory = workDirectory('venue-results');
  const workspaceId = id(),
    meetId = id(),
    scopeId = id();
  const scope = { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const venues = sizes.map((n) => ({
    venueId: id(),
    sourceEpoch: id(),
    entryIds: Array.from({ length: n }, () => id()),
  }));
  const rule = { kind: 'RULE', id: id(), revision: '1', digest: digest('adopted rule edition') };
  const engine = { kind: 'ENGINE', id: id(), revision: '2', digest: digest('official results engine') };
  const register = { scopeId, scope, ruleDependencies: [rule, engine], venues };
  const config = {
    database: join(directory, 'central.sqlite'),
    workspaceId,
    meetId,
    nodeId: id(),
    ownerEpoch: id(),
    profileId: id(),
    mode: 'ACTIVE',
    blobQuotaBytes: 1000000,
    uploadLifetimeMs: 600000,
    venueResultRegisters: [register],
  };
  config.receiptDeskRegisters = [
    {
      scopeId,
      scope,
      desks: [{ deskId: config.nodeId, storeEpoch: config.ownerEpoch, channel: 'Office', source: 'LOCAL' }],
    },
  ];
  let store = new NodeStore(config);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const reader = {
    permission: 'candidate-preparer',
    workspaceId,
    meetId,
    principalId: id(),
    scopeId,
    scopeDigest: receiptScopeKey(scope),
  };
  const actors = venues.map((v) => ({
    ...reader,
    permission: 'venue-result-submitter',
    venueId: v.venueId,
    sourceEpoch: v.sourceEpoch,
    principalId: id(),
    personId: id(),
    appointmentId: id(),
    appointmentGeneration: '0',
  }));
  const future = new Date(Date.now() + 600000).toISOString();
  const issue = (actor, cmd) => store.submit(actor, Buffer.from(JSON.stringify(cmd)));
  const overview = (actor = reader) => store.venueResults.page(actor, scopeId, new URLSearchParams());
  for (const actor of actors) {
    const fixture = structuredClone(
      fixtures.find((f) => f.operation === 'RegisterOfficialAppointment').value.payload.appointment,
    );
    Object.assign(fixture, {
      scope,
      appointmentId: actor.appointmentId,
      personId: actor.personId,
      generation: '0',
      eligibleFunctions: ['SubmitVenueResult'],
      validFrom: new Date(Date.now() - 60000).toISOString(),
      validUntil: future,
    });
    store.db
      .prepare('INSERT INTO authority_registry VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        workspaceId,
        meetId,
        'appointments',
        actor.appointmentId,
        0,
        id(),
        id(),
        'RegisterOfficialAppointment',
        digest(fixture),
        new Date().toISOString(),
        '{}',
        JSON.stringify(fixture),
        Buffer.from('{}'),
      );
  }
  const upload = (actor, value, mediaType) => {
    const bytes = Buffer.from(JSON.stringify(value));
    const hash = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const request = { uploadId: id(), expectedDigest: hash, expectedSize: String(bytes.length), mediaType, scope };
    store.blobs.begin(workspaceId, actor.principalId, request, future);
    store.blobs.put(workspaceId, actor.principalId, request.uploadId, 0, bytes.length, bytes);
    store.blobs.complete(workspaceId, actor.principalId, request);
    return { digest: hash, sizeBytes: String(bytes.length), mediaType, rendererDigest: digest('test renderer') };
  };
  const cmd = (index, previous, sourceRevision, rows, adopted = rule) => {
    const actor = actors[index],
      venue = venues[index],
      submissionId = id();
    const sheet = {
      workspaceId,
      meetId,
      scopeId,
      venueId: venue.venueId,
      sourceEpoch: venue.sourceEpoch,
      sourceRevision,
      submissionId,
      previousSubmissionId: previous,
      registerDigest: overview(actor).registerDigest,
      entries: rows,
    };
    const artifact = upload(actor, sheet, 'application/vnd.saika.venue-results+json');
    return {
      schemaVersion: '3.0',
      workspaceId,
      operation: 'SubmitVenueResult',
      commandId: id(),
      targetId: submissionId,
      expiresAt: future,
      payload: {
        submissionId,
        expectedMeetRevision: overview(actor).meetRevision,
        manifest: {
          meetId,
          venueId: venue.venueId,
          entryIds: venue.entryIds,
          resultRevisionIds: rows.map((r) => r.resultRevisionId),
          dependencies: [adopted, engine],
          unresolvedCaseIds: [],
          artifactRefs: [artifact],
        },
      },
    };
  };
  const row = (entryId, reportedResult) => ({ entryId, resultRevisionId: id(), reportedResult });
  return {
    reader,
    actors,
    register,
    issue,
    overview,
    upload,
    cmd,
    row,
    get store() {
      return store;
    },
    reopen(overrides = {}) {
      store.close();
      store = new NodeStore({ ...config, ...overrides });
    },
  };
}

test('the meet reconciles expected entries with authenticated venue editions and retains missing and superseded results', (t) => {
  const meet = venueMeet(t);
  const { reader, actors, register, issue, overview, cmd, row } = meet;
  const {
    scopeId,
    venues,
    ruleDependencies: [rule],
  } = register;
  assert.equal(overview().rows.filter((row) => row.state === 'AWAITING_SUBMISSION').length, 3);
  assert.equal(overview(actors[1]).rows.length, 1);
  const firstRow = row(venues[0].entryIds[0], '621.4');
  const first = cmd(0, null, '1', [firstRow]);
  const otherRow = row(venues[1].entryIds[0], '617.0');
  const before = cmd(1, null, '1', [otherRow]);
  const refuse = (changes, code) => {
    const invalid = structuredClone(first);
    invalid.commandId = id();
    Object.assign(invalid.payload.manifest, changes);
    assert.throws(() => issue(actors[0], invalid), { code });
    assert.equal(overview().meetRevision, '0');
  };
  const [sheet] = first.payload.manifest.artifactRefs;
  const otherSheet = cmd(0, null, '1', [row(venues[0].entryIds[1], '605.9')]).payload.manifest.artifactRefs[0];
  refuse({ entryIds: [firstRow.entryId], artifactRefs: [sheet, sheet] }, 'VENUE_ENTRY_REGISTER_CHANGED');
  refuse({ artifactRefs: [sheet, sheet] }, 'DUPLICATE_VENUE_ARTIFACT');
  refuse({ artifactRefs: [sheet, otherSheet] }, 'VENUE_SHEET_IDENTITY_MISMATCH');
  refuse({ resultRevisionIds: [id()] }, 'VENUE_RESULT_VERSIONS_UNVERIFIED');
  assert.equal(issue(actors[0], first).resultRef.id, first.targetId);
  assert.equal(issue(actors[0], first).replayed, true);
  assert.throws(() => issue(actors[1], before), { code: 'MEET_REVISION_CHANGED' });
  const pending = overview();
  assert.deepEqual(pending.rows.map((r) => r.state).sort(), ['AWAITING_SUBMISSION', 'MISSING_ENTRY', 'RECEIVED']);
  assert.ok(
    pending.rows
      .filter((r) => r.state !== 'RECEIVED')
      .every((r) => r.reportedResult === null && r.resultRevisionId === null),
  );
  const other = cmd(1, null, '1', [otherRow]);
  issue(actors[1], other);
  const nextRow = row(venues[0].entryIds[1], 'DNS'),
    corrected = row(firstRow.entryId, '622.0');
  const next = cmd(0, first.targetId, '2', [corrected, nextRow]);
  const fork = cmd(0, first.targetId, '2', [firstRow, nextRow]);
  issue(actors[0], next);
  const readEntry = (actor, submission, entry) => meet.store.venueResults.entry(actor, submission.targetId, entry);
  const initialFiling = readEntry(actors[0], first, firstRow.entryId);
  assert.equal(initialFiling.receipt.previousSubmissionId, null);
  assert.deepEqual(initialFiling.result, { resultRevisionId: firstRow.resultRevisionId, reportedResult: '621.4' });
  assert.deepEqual(readEntry(reader, next, firstRow.entryId).result, {
    resultRevisionId: corrected.resultRevisionId,
    reportedResult: '622.0',
  });
  assert.equal(readEntry(reader, first, nextRow.entryId).result, null);
  assert.throws(() => readEntry(actors[1], next, firstRow.entryId), { code: 'NOT_FOUND' });
  assert.throws(() => readEntry({ ...reader, permission: 'publication-reader' }, next, firstRow.entryId), {
    code: 'NOT_FOUND',
  });
  fork.payload.expectedMeetRevision = overview().meetRevision;
  assert.throws(() => issue(actors[0], fork), { code: 'VENUE_LINEAGE_CHANGED' });
  const unproven = cmd(0, next.targetId, '3', [
    { ...corrected, qualification: { status: 'DNS', sourceDigest: digest('unattached original') } },
    nextRow,
  ]);
  assert.throws(() => issue(actors[0], unproven), { code: 'QUALIFICATION_ORIGINAL_REQUIRED' });
  const reused = cmd(0, next.targetId, '3', [{ ...corrected, reportedResult: '599.0' }, nextRow]);
  assert.throws(() => issue(actors[0], reused), { code: 'RESULT_VERSION_CONFLICT' });
  assert.throws(() => meet.store.venueResults.get(actors[1], next.targetId), { code: 'NOT_FOUND' });
  const all = overview();
  assert.deepEqual(all.rows.map((r) => r.reportedResult).sort(), ['617.0', '622.0', 'DNS']);
  assert.equal(all.meetRevision, '3');
  issue(actors[0], { ...first, commandId: id(), payload: { ...first.payload, expectedMeetRevision: '3' } });
  assert.deepEqual(overview(), all);
  assert.equal(meet.store.venueResults.get(reader, first.targetId).sourceRevision, '1');
  meet.reopen();
  assert.deepEqual(overview(), all);
  const mismatch = cmd(0, next.targetId, '3', [corrected, nextRow], { ...rule, digest: digest('another edition') });
  issue(actors[0], mismatch);
  assert.ok(
    overview()
      .rows.filter((r) => r.venueId === venues[0].venueId)
      .every((r) => r.ruleStatus === 'REVIEW_REQUIRED'),
  );
  assert.equal(overview().rows.find((r) => r.venueId === venues[1].venueId).ruleStatus, 'MATCHED');
  const cut = candidateSources(meet.store, reader, scopeId, 'FINAL_RESULTS', id());
  assert.equal(cut.procedureProblem, 'PUBLICATION_RULE_NOT_CURRENT');
  assert.deepEqual(cut.receipt.blockers, ['NO_CONFIRMATION']);
  assert.deepEqual(cut.inputSubmissionIds, []);
  assert.deepEqual(cut.sources.find((v) => v.venueId === venues[0].venueId).issues, ['RULE_BASIS_DIFFERS']);
  assert.deepEqual(cut.sources.find((v) => v.venueId === venues[1].venueId).issues, []);
  assert.throws(() => candidateSources(meet.store, actors[0], scopeId, 'FINAL_RESULTS', id()), { code: 'NOT_FOUND' });
  const rotated = venues.map((venue, i) => (i === 0 ? { ...venue, sourceEpoch: id() } : venue));
  meet.reopen({ venueResultRegisters: [{ ...register, venues: rotated }] });
  assert.deepEqual(meet.store.supportedCommands(actors[0]), []);
  assert.ok(
    overview()
      .rows.filter((r) => r.venueId === venues[0].venueId)
      .every((r) => r.state === 'REGISTER_CHANGED' && r.reportedResult === null),
  );
  const oldEpoch = venues[0].sourceEpoch;
  venues[0] = rotated[0];
  actors[0].sourceEpoch = venues[0].sourceEpoch;
  const replacement = cmd(0, mismatch.targetId, '1', [corrected, nextRow]);
  issue(actors[0], replacement);
  venues[0] = { ...venues[0], sourceEpoch: oldEpoch };
  actors[0].sourceEpoch = oldEpoch;
  meet.reopen();
  const retired = cmd(0, replacement.targetId, '1', [firstRow, nextRow]);
  assert.throws(() => issue(actors[0], retired), { code: 'VENUE_EPOCH_RETIRED' });
  meet.store.db.exec('DROP TABLE venue_qualification_results');
  meet.reopen({ mode: 'RECOVERY' });
  assert.deepEqual(readEntry(reader, first, firstRow.entryId), initialFiling);
});

test('a conflict on a later entry rolls back earlier versions and leaves the previous edition current', (t) => {
  const meet = venueMeet(t);
  const { actors, register, row, cmd, issue, overview } = meet;
  const [first, second] = register.venues[0].entryIds;
  const filed = row(second, '618.0');
  const initial = cmd(0, null, '1', [filed]);
  issue(actors[0], initial);
  const previous = overview();
  const pending = row(first, '610.0');
  const conflict = cmd(0, initial.targetId, '2', [pending, { ...filed, reportedResult: '609.0' }]);
  assert.throws(() => issue(actors[0], conflict), { code: 'RESULT_VERSION_CONFLICT' });
  assert.deepEqual(overview(), previous);
  assert.throws(() => meet.store.venueResults.get(actors[0], conflict.targetId), { code: 'NOT_FOUND' });

  // The rejected entry's version must still be free for the corrected value.
  const corrected = { ...pending, reportedResult: '611.0' };
  const retry = cmd(0, initial.targetId, '2', [corrected, filed]);
  issue(actors[0], retry);
  const result = meet.store.venueResults.entry(actors[0], retry.targetId, first).result;
  assert.equal(result.resultRevisionId, corrected.resultRevisionId);
  assert.equal(result.reportedResult, corrected.reportedResult);
});

test('filing notifies dependent stores inside the transaction, after all entries, and skips replays', (t) => {
  const meet = venueMeet(t);
  const { actors, register, row, cmd, issue, overview } = meet;
  const rows = register.venues[0].entryIds.map((entryId) => row(entryId, 'DNS'));
  const submission = cmd(0, null, '1', rows);
  const { venueResults } = meet.store;
  const notify = venueResults.onSubmission;
  const failure = new Error('dependent store unavailable');
  const previous = overview();
  let attempts = 0;
  venueResults.onSubmission = (edition, entries, actor) => {
    attempts++;
    assert.equal(edition.submissionId, submission.targetId);
    assert.deepEqual([...entries.values()], rows);
    for (const { entryId, resultRevisionId } of rows) {
      assert.equal(venueResults.entry(actor, edition.submissionId, entryId).result.resultRevisionId, resultRevisionId);
    }
    notify?.(edition, entries, actor);
    if (attempts === 1) throw failure;
  };
  assert.throws(() => issue(actors[0], submission), failure);
  assert.deepEqual(overview(), previous);
  assert.equal(issue(actors[0], submission).resultRef.id, submission.targetId);
  assert.equal(issue(actors[0], submission).replayed, true);
  assert.equal(attempts, 2);
});

test('a venue page continues through a large roster and includes one row for an empty venue', (t) => {
  const meet = venueMeet(t, [33, 0]);
  const { register, actors, overview, reader, issue, cmd } = meet;
  const { scopeId, venues } = register;
  const page = (actor, query) => meet.store.venueResults.page(actor, scopeId, new URLSearchParams(query));
  const first = overview();
  assert.equal(first.rows.length, 32);
  assert.equal(first.next, '32');
  const cursor = { from: first.next, snapshot: first.snapshot };
  const rest = page(reader, cursor);
  assert.equal(rest.next, null);
  assert.equal(rest.snapshot, first.snapshot);
  const rows = [...first.rows, ...rest.rows];
  const expected = [...venues]
    .sort((a, b) => a.venueId.localeCompare(b.venueId))
    .flatMap(({ venueId, entryIds }) =>
      (entryIds.length ? [...entryIds].sort() : [null]).map((entryId) => [venueId, entryId]),
    );
  assert.deepEqual(
    rows.map(({ venueId, entryId }) => [venueId, entryId]),
    expected,
  );
  assert.ok(rows.every((row) => row.state === 'AWAITING_SUBMISSION'));
  assert.throws(() => page(actors[0], cursor), { code: 'VENUE_RESULTS_CHANGED' });
  assert.throws(() => page(reader, { ...cursor, from: '34' }), { code: 'INVALID_VENUE_PAGE', status: 400 });
  assert.throws(() => page(reader, { from: '032' }), { code: 'INVALID_VENUE_PAGE', status: 400 });
  assert.throws(() => page(reader, 'from=0&from=0'), { code: 'INVALID_VENUE_PAGE', status: 400 });

  issue(actors[1], cmd(1, null, '1', []));
  assert.throws(() => page(reader, cursor), { code: 'VENUE_RESULTS_CHANGED' });
  const empty = overview(actors[1]);
  assert.equal(empty.rows.length, 1);
  assert.equal(empty.rows[0].state, 'NO_ENTRIES_EXPECTED');
  assert.equal(empty.rows[0].entryId, null);
  assert.equal(empty.rows[0].resultRevisionId, null);
});

test('a filed version keeps its assigned attempt across replays and later editions', (t) => {
  const meet = venueMeet(t, [1]);
  const {
    actors: [actor],
    register,
    issue,
    cmd,
    row,
  } = meet;
  const { workspaceId, meetId, principalId } = actor;
  const [entryId] = register.venues[0].entryIds;
  const first = {
    entryId,
    personId: id(),
    attemptId: id(),
    eventId: id(),
    startsAt: '2026-12-20T09:00:00Z',
    endsAt: '2026-12-20T10:00:00Z',
  };
  const second = { ...first, attemptId: id(), startsAt: '2026-12-20T11:00:00Z', endsAt: '2026-12-20T12:00:00Z' };
  const timetable = { meetId, scheduleRevision: '1', slots: [first, second] };
  const documentDigest = meet.upload(actor, timetable, 'application/json').digest;
  const caseId = id();
  const receipt = {
    scope: register.scope,
    caseKind: 'SCHEDULE_VARIATION',
    evidenceRefs: [{ kind: 'DOCUMENT', digest: documentDigest }],
  };
  meet.store.db
    .prepare('INSERT INTO case_receipts(workspace,case_id,meet_id,owner,receipt_digest,record) VALUES(?,?,?,?,?,?)')
    .run(workspaceId, caseId, meetId, principalId, digest(receipt), JSON.stringify(receipt));
  const attemptTimetable = { caseId, documentDigest };
  meet.reopen({ venueResultRegisters: [{ ...register, attemptTimetable }] });

  const result = { ...row(entryId, '620.0'), attemptId: first.attemptId };
  const original = cmd(0, null, '1', [result]);
  issue(actor, original);
  assert.equal(issue(actor, original).replayed, true);
  const readAttempt = (submission) => meet.store.venueResults.entry(actor, submission.targetId, entryId).result.attempt;
  assert.deepEqual(readAttempt(original), { caseId, documentDigest, scheduleRevision: '1', slot: first });

  const changed = cmd(0, original.targetId, '2', [{ ...result, attemptId: second.attemptId }]);
  assert.throws(() => issue(actor, changed), { code: 'RESULT_VERSION_CONFLICT' });
  const same = cmd(0, original.targetId, '2', [result]);
  issue(actor, same);
  assert.deepEqual(readAttempt(same), readAttempt(original));
});

test('a full page only offers another page when the reader can see another entry or venue', (t) => {
  const meet = venueMeet(t, [32, 32]);
  const { register, actors, reader, overview } = meet;
  for (const actor of actors) {
    const own = overview(actor);
    assert.equal(own.rows.length, 32);
    assert.equal(own.next, null);
    assert.ok(own.rows.every((row) => row.venueId === actor.venueId));
  }

  const first = overview();
  assert.equal(first.next, '32');
  const second = meet.store.venueResults.page(
    reader,
    register.scopeId,
    new URLSearchParams({ from: first.next, snapshot: first.snapshot }),
  );
  assert.equal(second.rows.length, 32);
  assert.equal(second.next, null);
  assert.notEqual(first.rows[0].venueId, second.rows[0].venueId);
  assert.equal(new Set([...first.rows, ...second.rows].map((row) => row.entryId)).size, 64);
});
