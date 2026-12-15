// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { ArchiveMapReader } from '../src/archive-map-reader.mjs';
import { containsArchivedMember } from '../src/archive-scope-review.mjs';
import { ArchivedResultInputs } from '../src/archived-result-inputs.mjs';
import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';

test('filing one archived input preserves unrelated pending interpretations and their original scopes', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const id = randomUUID,
    workspaceId = id(),
    scopeId = id(),
    venueId = id(),
    sourceEpoch = id(),
    entryId = id();
  const plan = { registerDigest: digest('registered venue and entries'), basis: [] };
  const store = new ArchivedResultInputs(db, { plans: new Map([[scopeId, plan]]), assigned: () => true }, false);
  const actor = { workspaceId, scopeId, venueId, sourceEpoch, permission: 'venue-result-submitter' };
  const row = (score) => ({
    entryId,
    resultRevisionId: id(),
    reportedResult: String(score),
    qualification: {
      status: 'RANKED',
      sourceDigest: digest('archive ' + score),
      totalX10: score * 10,
      innerTens: null,
      seriesTotalsX10: null,
    },
  });
  const pending = (value) => {
    const job = id();
    db.prepare(
      `INSERT INTO archived_result_inputs(job,command,workspace,scope,venue,epoch,register_digest,recorder,decoder,meaning,rows,source_command) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      job,
      id(),
      workspaceId,
      scopeId,
      venueId,
      sourceEpoch,
      plan.registerDigest,
      '{}',
      digest('archival reader'),
      digest(value),
      JSON.stringify([value]),
      Buffer.from('{"payload":{}}'),
    );
    return job;
  };
  const first = row(14),
    second = row(15);
  const job1 = pending(first),
    job2 = pending(second);
  const record = { workspaceId, scopeId, venueId, sourceEpoch, submissionId: id(), ruleDependencies: [] };
  const submit = (r, value) => store.filed(r, new Map([[value.entryId, value]]));
  submit({ ...record, sourceEpoch: id() }, first);
  assert.equal(store.get(actor, 'jobs', job1).state, 'RUNNING');
  assert.doesNotThrow(() => store.assertResolved(workspaceId, id()));
  submit(record, { ...first, resultRevisionId: id() });
  const result = store.get(actor, 'jobs', job1);
  assert.equal(result.state, 'SUCCEEDED');
  assert.equal(store.get(actor, 'interpretations', job1).status, 'PENDING');
  assert.equal(store.get(actor, 'interpretations', result.resultRef.id).status, 'CHANGED_MEANING');
  assert.throws(() => store.assertResolved(workspaceId, scopeId), { code: 'ARCHIVED_RESULT_INPUT_PENDING' });
  assert.deepEqual([...store.pendingVenues(workspaceId, scopeId)], [venueId]);
  assert.equal(store.get(actor, 'jobs', job2).state, 'RUNNING');
  assert.throws(() => store.get({ ...actor, venueId: id() }, 'interpretations', job1), { code: 'NOT_FOUND' });
  submit({ ...record, submissionId: id() }, second);
  assert.doesNotThrow(() => store.assertResolved(workspaceId, scopeId));
  assert.deepEqual(store.pendingVenues(workspaceId, scopeId), new Set());
  const jobs = store.list(actor, 'jobs', null, 10);
  assert.deepEqual(jobs, [job1, job2].sort());
  assert.equal(store.list(actor, 'interpretations', null, 10).length, 4);
  assert.throws(
    () => db.prepare('UPDATE archived_result_inputs SET meaning=? WHERE job=?').run(digest('other'), job1),
    /Immutable archive/,
  );
});

function duplicateFixture(t, quarantineLimits, blobs = { content: () => ({ size: 1 }) }) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const id = randomUUID;
  const workspaceId = id(),
    scopeId = id(),
    venueId = id(),
    sourceEpoch = id(),
    meetId = id(),
    entryId = id();
  const scope = { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const actor = {
    workspaceId,
    scopeId,
    venueId,
    sourceEpoch,
    meetId,
    principalId: id(),
    personId: id(),
    appointmentId: id(),
    appointmentGeneration: '1',
    permission: 'venue-result-submitter',
  };
  db.exec('CREATE TABLE authority_registry(workspace,meet,kind,id,version,record)');
  db.prepare('INSERT INTO authority_registry VALUES(?,?,?,?,?,?)').run(
    workspaceId,
    meetId,
    'appointments',
    actor.appointmentId,
    1,
    JSON.stringify({
      appointmentId: actor.appointmentId,
      personId: actor.personId,
      generation: '1',
      scope,
      validFrom: '2000-01-01T00:00:00Z',
      validUntil: '2100-01-01T00:00:00Z',
      eligibleFunctions: ['ImportManualEvidence', 'CancelJob'],
    }),
  );
  const plan = { scope, registerDigest: digest('registration'), byVenue: new Map([[venueId, {}]]) };
  const submissionId = id();
  const row = (sourceDigest) => ({
    entryId,
    resultRevisionId: id(),
    reportedResult: 'Filed',
    qualification: { status: 'RANKED', sourceDigest, totalX10: 2000, innerTens: 1, seriesTotalsX10: [990, 1010] },
  });
  const paper = row(digest('paper')),
    digital = row(digest('electronic'));
  let current = structuredClone(digital);
  const store = new ArchivedResultInputs(
    db,
    {
      plans: new Map([[scopeId, plan]]),
      blobs,
      assigned: () => true,
      currentHead: () => ({ record: { submissionId }, current: true, ruleStatus: 'MATCHED' }),
      entry: () => ({ result: current }),
    },
    false,
    quarantineLimits,
  );
  t.after(() => store.reader.close());
  const add = (originKind, item, rows = [item]) => {
    const importId = id(),
      commandId = id();
    db.prepare(
      'INSERT INTO archived_result_inputs(job,command,workspace,scope,venue,epoch,register_digest,recorder,baseline,decoder,meaning,rows,source_command) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      importId,
      commandId,
      workspaceId,
      scopeId,
      venueId,
      sourceEpoch,
      plan.registerDigest,
      JSON.stringify(actor),
      submissionId,
      digest('decoder'),
      digest(item),
      JSON.stringify(rows),
      Buffer.from(
        JSON.stringify({ payload: { importId, originKind, sourceArtifactDigest: item.qualification.sourceDigest } }),
      ),
    );
    return importId;
  };
  return {
    actor,
    add,
    digital,
    paper,
    store,
    submissionId,
    workspaceId,
    scopeId,
    setCurrent: (row) => (current = row),
  };
}

test('a busy venue does not reopen or hash another archived original', async (t) => {
  const original = Buffer.from('{}');
  let opens = 0;
  const { actor, store } = duplicateFixture(t, undefined, {
    content() {
      opens++;
      return { size: original.length, chunks: [original] };
    },
  });
  const request = () => {
    const importId = randomUUID();
    return {
      targetId: importId,
      payload: {
        importId,
        originKind: 'OFFLINE_MEDIA',
        sourceArtifactDigest: digest('source'),
        recordManifestDigest: digest({}),
        evidenceRefs: [],
      },
    };
  };
  const first = store.prepare(actor, request());
  const admitted = opens;
  await assert.rejects(store.prepare(actor, request()), { code: 'ARCHIVE_READER_BUSY' });
  await first;
  assert.ok(admitted > 0);
  assert.equal(opens, admitted);
});

test('retains the first unreadable receipt when the venue or Node quarantine fills', (t) => {
  for (const [total, code] of [
    [2, 'ARCHIVE_VENUE_QUARANTINE_LIMIT'],
    [1, 'ARCHIVE_NODE_QUARANTINE_LIMIT'],
  ]) {
    const { actor, store } = duplicateFixture(t, { perVenue: 1, total });
    const file = (importId) => {
      const request = {
        targetId: importId,
        commandId: randomUUID(),
        payload: {
          importId,
          originKind: 'OFFLINE_MEDIA',
          sourceArtifactDigest: digest('document'),
          recordManifestDigest: digest(importId),
          evidenceRefs: [],
        },
      };
      store.import(actor, request, Buffer.from(JSON.stringify(request)), { issue: 'INVALID_ARCHIVE_RESULT_MAP' });
    };
    const first = randomUUID();
    assert.throws(() => file(first), { code: 'INVALID_ARCHIVE_RESULT_MAP', commitState: true });
    const kept = store.receipt(actor, first);
    assert.throws(() => file(randomUUID()), { code, status: 507 });
    assert.deepEqual(store.list(actor, 'jobs', null, 10), [first]);
    assert.deepEqual(store.receipt(actor, first), kept);
  }
});

test('an archived paper duplicate requires agreement of the current, archived and paper entries', (t) => {
  const { actor, add, digital, paper, store, submissionId, workspaceId, scopeId, setCurrent } = duplicateFixture(t);
  const id = randomUUID;
  const job = add('PAPER', paper),
    paired = add('OFFLINE_MEDIA', digital);
  const cancel = {
    targetId: job,
    payload: {
      jobId: job,
      expectedJobRevision: '1',
      reason: 'Verified original register.',
      duplicateOf: { inputId: paired, submissionId, sourceDigest: digital.qualification.sourceDigest },
    },
  };
  const withdraw = () => store.cancel(actor, cancel, Buffer.from(JSON.stringify(cancel)));
  assert.throws(withdraw, { code: 'ARCHIVE_DUPLICATE_NOT_VERIFIED' });
  store.resolve(paired, 'SAME_MEANING', submissionId);
  const changed = structuredClone(digital);
  changed.qualification.seriesTotalsX10.reverse();
  setCurrent(changed);
  assert.throws(withdraw, { code: 'ARCHIVE_DUPLICATE_NOT_VERIFIED' });
  assert.throws(() => store.assertResolved(workspaceId, scopeId), { code: 'ARCHIVED_RESULT_INPUT_PENDING' });
  setCurrent(digital);
  withdraw();
  assert.doesNotThrow(() => store.assertResolved(workspaceId, scopeId));
  assert.equal(store.get(actor, 'jobs', paired).state, 'SUCCEEDED');
  assert.equal(store.get(actor, 'jobs', job).state, 'CANCELLED');
});

test('a reviewed electronic reissue preserves the original meaning only after all mapped entries agree', (t) => {
  const { actor, add, digital, store, submissionId, workspaceId, scopeId, setCurrent } = duplicateFixture(t);
  setCurrent(digital);
  const original = add('OFFLINE_MEDIA', digital);
  store.resolve(original, 'SAME_MEANING', submissionId);
  const old = store.get(actor, 'jobs', original);
  const reissue = structuredClone(digital);
  reissue.qualification.sourceDigest = digest('reissued PDF');
  reissue.resultRevisionId = randomUUID();
  const pending = add('OFFLINE_MEDIA', reissue);
  const reference = { inputId: original, submissionId, sourceDigest: digital.qualification.sourceDigest };
  const review = (job, against = reference) => {
    const command = {
      commandId: randomUUID(),
      targetId: job,
      payload: {
        importId: job,
        sourceArtifactDigest: reissue.qualification.sourceDigest,
        originKind: 'OFFLINE_MEDIA',
        equivalenceReview: {
          reason: 'The office checked both printed editions against the register.',
          reference: against,
        },
      },
    };
    return store.reviewEquivalence(actor, command);
  };
  assert.throws(() => store.assertResolved(workspaceId, scopeId), { code: 'ARCHIVED_RESULT_INPUT_PENDING' });
  assert.throws(() => review(pending, { ...reference, submissionId: randomUUID() }), {
    code: 'ARCHIVE_DUPLICATE_NOT_VERIFIED',
  });
  const incomplete = add('OFFLINE_MEDIA', digital, [digital, { ...digital, entryId: randomUUID() }]);
  store.resolve(incomplete, 'SAME_MEANING', submissionId);
  assert.throws(() => review(pending, { ...reference, inputId: incomplete }), {
    code: 'ARCHIVE_DUPLICATE_NOT_VERIFIED',
  });
  const changed = structuredClone(digital);
  changed.qualification.seriesTotalsX10.reverse();
  setCurrent(changed);
  assert.throws(() => review(pending), { code: 'ARCHIVE_DUPLICATE_NOT_VERIFIED' });
  setCurrent(digital);
  review(pending);
  assert.doesNotThrow(() => store.assertResolved(workspaceId, scopeId));
  assert.equal(store.get(actor, 'interpretations', pending).status, 'PENDING');
  const final = store.get(actor, 'jobs', pending);
  assert.equal(final.state, 'SUCCEEDED');
  const interpretation = store.get(actor, 'interpretations', final.resultRef.id);
  assert.equal(interpretation.status, 'SAME_MEANING');
  assert.equal(interpretation.meaningDigest, store.get(actor, 'interpretations', old.resultRef.id).meaningDigest);
  assert.throws(() => review(pending), { code: 'ARCHIVE_IMPORT_ALREADY_RESOLVED' });
});

test('a bounded office map reader releases its slot after a deadline and accepts a later file', async (t) => {
  const bytes = Buffer.from('{}');
  const reader = new ArchiveMapReader({ deadlineMs: 1 });
  const pending = reader.read(bytes);
  await assert.rejects(reader.read(bytes), { code: 'ARCHIVE_READER_BUSY' });
  assert.deepEqual(await pending, { issue: 'ARCHIVE_MAP_READ_TIMEOUT' });
  assert.deepEqual(await reader.read(bytes), { issue: 'ARCHIVE_MAP_READ_TIMEOUT' });
  const normal = new ArchiveMapReader();
  t.after(() => normal.close());
  assert.deepEqual(await normal.read(bytes), { issue: 'INVALID_ARCHIVE_RESULT_MAP' });
  const sheet = {
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    scopeId: randomUUID(),
    venueId: randomUUID(),
    sourceEpoch: randomUUID(),
    sourceRevision: '1',
    submissionId: randomUUID(),
    previousSubmissionId: null,
    registerDigest: digest('original register'),
    entries: [],
  };
  assert.deepEqual(await normal.read(Buffer.from(JSON.stringify(sheet))), { map: sheet });
});

test('archived documents from distinct venues keep their turn and share a bounded reader', async () => {
  const reader = new ArchiveMapReader();
  const paper = Buffer.from(JSON.stringify({ form: 'ARCHIVED_CORRESPONDENCE', reference: 'A-24' }));
  const completed = [];
  const read = (venue) =>
    reader.read(paper, venue).then((result) => {
      completed.push(venue);
      return result;
    });
  const admitted = Promise.all(['A', 'B', 'C', 'D'].map(read));
  const busy = { code: 'ARCHIVE_READER_BUSY' };
  await Promise.all([
    assert.rejects(read('A'), busy),
    assert.rejects(read('B'), busy),
    assert.rejects(read('E'), busy),
  ]);
  const responses = await admitted;
  assert.deepEqual(completed, ['A', 'B', 'C', 'D']);
  assert(responses.every((response) => response.issue === 'INVALID_ARCHIVE_RESULT_MAP'));
  assert.deepEqual(await read('E'), { issue: 'INVALID_ARCHIVE_RESULT_MAP' });
  reader.close();
});

test('closing the office reader releases waiting venues without starting more work', async () => {
  const reader = new ArchiveMapReader();
  const bytes = Buffer.from('{}');
  const unavailable = { code: 'ARCHIVE_READER_UNAVAILABLE' };
  const first = assert.rejects(reader.read(bytes, 'A'), unavailable);
  const second = assert.rejects(reader.read(bytes, 'B'), unavailable);
  reader.close();
  await Promise.all([first, second, assert.rejects(reader.read(bytes, 'C'), unavailable)]);
});

test('reads the source identity of a self-contained archived venue return and only its declared format', async (t) => {
  const reader = new ArchiveMapReader();
  t.after(() => reader.close());
  const sheet = {
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    scopeId: randomUUID(),
    venueId: randomUUID(),
    sourceEpoch: randomUUID(),
    sourceRevision: '1',
    submissionId: randomUUID(),
    previousSubmissionId: null,
    registerDigest: digest('registered'),
    entries: [{ entryId: randomUUID(), resultRevisionId: randomUUID(), reportedResult: '214' }],
  };
  const record = {
    schemaVersion: '3.0',
    workspaceId: sheet.workspaceId,
    originSourceId: sheet.venueId,
    eventId: randomUUID(),
    streamId: randomUUID(),
    captureSeq: '1',
    recordKind: 'EXTERNAL_RESULT',
    bindingSegmentId: null,
    capturedAt: null,
    sourceOrder: null,
    payloadSchema: 'application/vnd.saika.venue-results+json',
    data: sheet,
  };
  const decode = (body) => reader.read(Buffer.from(JSON.stringify({ ...body, eventDigest: digest(body) })));
  assert.deepEqual(await decode(record), { map: sheet, sourceEventId: record.eventId });
  for (const change of [
    { payloadSchema: 'unrecognized-result-sheet' },
    { workspaceId: randomUUID() },
    { recordKind: 'DIAGNOSTIC' },
  ])
    assert.deepEqual(await decode({ ...record, ...change }), { issue: 'INVALID_ARCHIVE_RESULT_MAP' });
  assert.deepEqual(
    await reader.read(Buffer.from(JSON.stringify({ ...record, eventDigest: digest('different original') }))),
    { issue: 'INVALID_ARCHIVE_RESULT_MAP' },
  );
});

test('a detached archive member matches a full record across stored chunk boundaries', async () => {
  const document = Buffer.from('{"form":"venue return"}  ');
  const stored = (...records) => ({
    chunks: [...Buffer.from(records.join(''))].map((byte) => Uint8Array.of(byte)),
  });
  assert.equal(await containsArchivedMember(stored('other\n', document, '\r\nend'), document), true);
  assert.equal(
    await containsArchivedMember(stored('other\n', document), Buffer.concat([document, Buffer.from('\n')])),
    true,
  );
  assert.equal(await containsArchivedMember(stored('prefix ', document, '\n', document, '?'), document), false);
  assert.equal(await containsArchivedMember(stored('prefix ', document, '\n'), document), false);
});
