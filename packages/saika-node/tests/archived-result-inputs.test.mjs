// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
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
