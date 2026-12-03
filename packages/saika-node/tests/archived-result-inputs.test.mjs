// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ArchiveMapReader } from '../src/archive-map-reader.mjs';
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

test('an archived paper duplicate requires agreement of the current, archived and paper entries', (t) => {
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
      assigned: () => true,
      currentHead: () => ({ record: { submissionId }, current: true, ruleStatus: 'MATCHED' }),
      entry: () => ({ result: current }),
    },
    false,
  );
  const add = (originKind, item) => {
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
      JSON.stringify([item]),
      Buffer.from(JSON.stringify({ payload: { originKind, sourceArtifactDigest: item.qualification.sourceDigest } })),
    );
    return importId;
  };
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
  current.qualification.seriesTotalsX10.reverse();
  assert.throws(withdraw, { code: 'ARCHIVE_DUPLICATE_NOT_VERIFIED' });
  assert.throws(() => store.assertResolved(workspaceId, scopeId), { code: 'ARCHIVED_RESULT_INPUT_PENDING' });
  current = digital;
  withdraw();
  assert.doesNotThrow(() => store.assertResolved(workspaceId, scopeId));
  assert.equal(store.get(actor, 'jobs', paired).state, 'SUCCEEDED');
  assert.equal(store.get(actor, 'jobs', job).state, 'CANCELLED');
});

test('a bounded office map reader releases its slot after a deadline and accepts a later file', async () => {
  const bytes = Buffer.from('{}');
  const reader = new ArchiveMapReader({ deadlineMs: 1 });
  const pending = reader.read(bytes);
  await assert.rejects(reader.read(bytes), { code: 'ARCHIVE_READER_BUSY' });
  assert.deepEqual(await pending, { issue: 'ARCHIVE_MAP_READ_TIMEOUT' });
  assert.deepEqual(await reader.read(bytes), { issue: 'ARCHIVE_MAP_READ_TIMEOUT' });
  const normal = new ArchiveMapReader();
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
