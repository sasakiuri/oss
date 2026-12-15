// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { constants } from 'node:sqlite';
import test from 'node:test';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { NodeStore } from '../src/node-store.mjs';
import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';

test('a restarted renderer retains its edition, reads only the frozen submission and seals the actual document', async (t) => {
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, 'candidate-'));
  const id = randomUUID,
    workspaceId = id(),
    meetId = id(),
    scopeId = id(),
    venueId = id(),
    submission = id(),
    epoch = id(),
    job = id(),
    candidate = id(),
    publication = id();
  const config = {
    database: join(directory, 'meet.sqlite'),
    workspaceId,
    meetId,
    nodeId: id(),
    ownerEpoch: id(),
    profileId: id(),
    mode: 'ACTIVE',
  };
  const actor = {
    permission: 'candidate-preparer',
    prepareCandidates: true,
    workspaceId,
    meetId,
    scopeId,
    scopeDigest: digest('scope'),
    principalId: id(),
    personId: id(),
  };
  const count = 900;
  const source = {
    venueId,
    submissionId: submission,
    manifestDigest: digest('venue edition'),
    expectedEntries: String(count),
    reportedEntries: String(count),
    issues: [],
  };
  const cut = {
    workspaceId,
    scopeId,
    purpose: 'LIVE_INFORMATION',
    sources: [source],
    inputSubmissionIds: [submission],
    receipt: { dependency: { digest: digest('receipt') } },
    procedure: { policyDigest: digest('information procedure') },
    caseReview: { count: '0', unresolved: '0', applicationPending: '0', digest: digest([]) },
  };
  cut.cutDigest = digest(cut);
  const renderer =
    'sha256:' +
    createHash('sha256')
      .update(readFileSync(new URL('../src/venue-bulletin.mjs', import.meta.url)))
      .digest('hex');
  let store = new NodeStore(config);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  // Start with persisted input editions and a reservation as left by a stopped writer.
  const h = (seq, submissionId) =>
    store.db
      .prepare('INSERT INTO venue_result_submissions VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(seq, workspaceId, meetId, submissionId, scopeId, venueId, epoch, digest('entries'), '{}', Buffer.from('{}'));
  store.db.exec('BEGIN');
  h(1, submission);
  const correction = id();
  h(2, correction);
  const version = store.db.prepare('INSERT INTO venue_result_versions VALUES(?,?,?,?,?)');
  const member = store.db.prepare('INSERT INTO venue_result_members VALUES(?,?,?,?)');
  for (let i = 0; i < count; i++) {
    const entry = id(),
      old = id(),
      revised = id();
    version.run(workspaceId, old, venueId, entry, '<原本> & ' + 'a'.repeat(300));
    member.run(workspaceId, submission, entry, old);
    version.run(workspaceId, revised, venueId, entry, 'newer edition');
    member.run(workspaceId, correction, entry, revised);
  }
  const reserve = (jobId, candidateId, pubId, edition, rendererDigest = renderer, preparer = actor) =>
    store.db
      .prepare('INSERT INTO candidate_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        jobId,
        id(),
        workspaceId,
        meetId,
        scopeId,
        actor.scopeDigest,
        preparer.principalId,
        preparer.personId,
        candidateId,
        pubId,
        edition,
        '0',
        '1',
        JSON.stringify(cut),
        '[]',
        rendererDigest,
        Buffer.from('{}'),
      );
  reserve(job, candidate, publication, 7);
  store.db.prepare("INSERT INTO candidate_job_status VALUES(?,'QUEUED',1,0,NULL,NULL)").run(job);
  store.db.exec('COMMIT');
  assert.throws(() => store.candidates.get(actor, 'result-candidates', candidate), { code: 'NOT_FOUND' });
  await nextTurn();
  assert.equal(store.candidates.progress(actor, job).job.state, 'RUNNING');
  store.close();
  store = new NodeStore({ ...config, mode: 'RECOVERY' });
  await nextTurn();
  assert.equal(store.candidates.progress(actor, job).job.attempt, '1');
  assert.throws(() => store.candidates.document(actor, candidate), { code: 'NOT_FOUND' });
  store.close();
  store = new NodeStore(config);
  // The records connection must remain available without reading any report rows itself.
  store.db.setAuthorizer((action, table) =>
    action === constants.SQLITE_READ && table === 'venue_result_versions' ? constants.SQLITE_DENY : constants.SQLITE_OK,
  );
  async function waitForTerminal(id) {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const record = store.candidates.progress(actor, id);
      if (!['QUEUED', 'RUNNING'].includes(record.job.state)) return record;
      await delay(5);
    }
    assert.fail('Candidate job remained active after the render queue drained.');
  }
  assert.equal((await waitForTerminal(job)).job.state, 'SUCCEEDED');
  const result = store.candidates.get(actor, 'result-candidates', candidate),
    saved = store.candidates.progress(actor, job);
  const { candidateDigest, ...contents } = result;
  assert.equal(candidateDigest, digest(contents));
  assert.equal(saved.job.attempt, '2');
  assert.equal(saved.plannedEdition, '7');
  assert.equal(result.plannedPublicationId, publication);
  assert.deepEqual(result.result.preparedBy, { principalId: actor.principalId, personId: actor.personId });
  const doc = Buffer.concat([...store.candidates.document(actor, candidate).chunks]);
  assert.ok(doc.length > 256 * 1024);
  assert.equal('sha256:' + createHash('sha256').update(doc).digest('hex'), result.artifacts[0].digest);
  assert.equal(result.artifacts[0].sizeBytes, String(doc.length));
  assert.ok(!doc.includes('newer edition') && doc.includes('&lt;原本&gt; &amp;'));
  assert.throws(() => store.candidates.get({ ...actor, personId: id() }, 'result-candidates', candidate), {
    code: 'NOT_FOUND',
  });
  assert.throws(() =>
    store.db.prepare('UPDATE candidate_artifact_chunks SET bytes=? WHERE job=?').run(Buffer.from('changed'), job),
  );
  const stop = {
    targetId: job,
    payload: { jobId: job, expectedJobRevision: saved.jobRevision, reason: 'Already completed' },
  };
  assert.throws(
    () =>
      store.candidates.cancel(
        actor,
        { ...stop, payload: { ...stop.payload, expectedJobRevision: '1' } },
        Buffer.from('{}'),
      ),
    { code: 'JOB_REVISION_CHANGED' },
  );
  store.candidates.cancel(actor, stop, Buffer.from('{}'));
  assert.deepEqual(store.candidates.progress(actor, job), saved);
  const failedJob = id(),
    failedCandidate = id();
  reserve(failedJob, failedCandidate, id(), 8, digest('previous renderer'));
  store.db.prepare("INSERT INTO candidate_job_status VALUES(?,'QUEUED',1,0,NULL,NULL)").run(failedJob);
  store.candidates.schedule();
  const failed = await waitForTerminal(failedJob);
  assert.equal(failed.job.state, 'FAILED');
  assert.equal(failed.job.problem.code, 'RESERVED_RENDERER_UNAVAILABLE');
  assert.equal(failed.job.resultRef, null);
  assert.throws(() => store.candidates.document(actor, failedCandidate), { code: 'NOT_FOUND' });
  assert.deepEqual(store.candidates.list(actor, 'result-candidates', null, 10), [candidate]);
  assert.deepEqual(store.candidates.list(actor, 'jobs', null, 10), [job, failedJob].sort());
  assert.deepEqual(store.candidates.list({ ...actor, principalId: id() }, 'jobs', null, 10), []);

  const cancelledJob = id(),
    cancelledCandidate = id(),
    followingJob = id(),
    followingCandidate = id();
  reserve(cancelledJob, cancelledCandidate, id(), 9);
  reserve(followingJob, followingCandidate, id(), 10);
  const enqueue = store.db.prepare("INSERT INTO candidate_job_status VALUES(?,'QUEUED',1,0,NULL,NULL)");
  enqueue.run(cancelledJob);
  enqueue.run(followingJob);
  store.candidates.schedule();
  await nextTurn();
  const active = store.candidates.progress(actor, cancelledJob);
  assert.equal(active.job.state, 'RUNNING');
  const waiting = store.candidates.queue(actor, followingJob);
  assert.equal(waiting.progress.job.state, 'QUEUED');
  assert.equal(waiting.requestedByPersonId, actor.personId);
  assert.equal(waiting.predecessor.jobId, cancelledJob);
  assert.equal(waiting.predecessor.jobRevision, active.jobRevision);
  assert.equal(waiting.predecessor.recordedState, 'RUNNING');
  assert.equal(waiting.predecessor.requestedByPersonId, actor.personId);
  assert.equal(store.candidates.queue(actor, cancelledJob).predecessor, null);
  assert.throws(() => store.candidates.queue({ ...actor, principalId: id() }, followingJob), { code: 'NOT_FOUND' });
  store.candidates.cancel(
    actor,
    {
      targetId: cancelledJob,
      payload: { jobId: cancelledJob, expectedJobRevision: active.jobRevision, reason: 'Wrong edition requested' },
    },
    Buffer.from('{}'),
  );
  assert.equal((await waitForTerminal(followingJob)).job.state, 'SUCCEEDED');
  assert.equal(store.candidates.progress(actor, cancelledJob).job.state, 'CANCELLED');
  assert.equal(store.candidates.queue(actor, followingJob).predecessor, null);
  assert.throws(() => store.candidates.document(actor, cancelledCandidate), { code: 'NOT_FOUND' });
  assert.equal(
    store.db.prepare('SELECT count(*) AS n FROM candidate_artifact_chunks WHERE job=?').get(cancelledJob).n,
    0,
  );

  const lowSpaceJob = id();
  reserve(lowSpaceJob, id(), id(), 11);
  enqueue.run(lowSpaceJob);
  store.candidates.schedule();
  await nextTurn();
  assert.equal(store.candidates.progress(actor, lowSpaceJob).job.state, 'RUNNING');
  const pages = store.db.prepare('PRAGMA page_count').get().page_count;
  store.db.exec('PRAGMA max_page_count=' + (pages + 2048));
  const deferred = await waitForTerminal(lowSpaceJob);
  assert.equal(deferred.job.state, 'FAILED');
  assert.equal(deferred.job.problem.code, 'REPORT_STORAGE_CRITICAL');
  assert.equal(deferred.job.resultRef, null);
  assert.equal(
    store.db.prepare('SELECT count(*) AS n FROM candidate_artifact_chunks WHERE job=?').get(lowSpaceJob).n,
    0,
  );
  assert.deepEqual(Buffer.concat([...store.candidates.document(actor, candidate).chunks]), doc);
  const privateJob = id(),
    ownJob = id();
  reserve(privateJob, id(), id(), 12, renderer, { ...actor, personId: id() });
  reserve(ownJob, id(), id(), 13);
  enqueue.run(privateJob);
  enqueue.run(ownJob);
  assert.deepEqual(store.candidates.queue(actor, ownJob).predecessor, { access: 'OTHER_ASSIGNMENT' });
  assert.throws(() => store.candidates.queue(actor, privateJob), { code: 'NOT_FOUND' });
});
