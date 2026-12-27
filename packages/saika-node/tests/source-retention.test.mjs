// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID as id } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { NodeStore } from '../src/app/node-store.mjs';
import { reviewSourceRetention } from '../src/source-retention.mjs';

import { workDirectory } from './support/work-dir.mjs';

test('a due original remains protected by every active job using its frozen edition and by each outstanding hold', (t) => {
  const dir = workDirectory('retention');
  const workspaceId = id(),
    meetId = id(),
    scopeId = id(),
    database = join(dir, 'office.sqlite');
  const store = new NodeStore({
    workspaceId,
    meetId,
    database,
    mode: 'ACTIVE',
    nodeId: id(),
    ownerEpoch: id(),
    profileId: id(),
  });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const bytes = Buffer.from('signed office return');
  const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const upload = {
    uploadId: id(),
    expectedDigest: digest,
    expectedSize: String(bytes.length),
    mediaType: 'application/pdf',
    scope: { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] },
  };
  const owner = id(),
    future = new Date(Date.now() + 60000).toISOString(),
    due = '2000-01-01T00:00:00Z';
  store.blobs.begin(workspaceId, owner, upload, future);
  store.blobs.put(workspaceId, owner, upload.uploadId, 0, bytes.length, bytes);
  const review = (date = due) => reviewSourceRetention(store.db, digest, date);
  assert.throws(() => review(), /verified original/i);
  store.blobs.complete(workspaceId, owner, upload);
  const submission = id(),
    other = id();
  const edition = (key, refs) =>
    store.db
      .prepare('INSERT INTO venue_result_submissions VALUES(NULL,?,?,?,?,?,?,?,?,?)')
      .run(workspaceId, meetId, key, scopeId, id(), id(), digest, JSON.stringify({ artifactRefs: refs }), bytes);
  edition(submission, [{ digest }]);
  edition(other, []);
  function job(inputs, state, qualification, number) {
    const key = id(),
      candidate = id();
    store.db
      .prepare('INSERT INTO candidate_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        key,
        id(),
        workspaceId,
        meetId,
        scopeId,
        digest,
        id(),
        id(),
        candidate,
        id(),
        number,
        '0',
        '1',
        JSON.stringify({ inputSubmissionIds: inputs, qualification }),
        '[]',
        digest,
        bytes,
      );
    store.db.prepare('INSERT INTO candidate_job_status VALUES(?,?,1,1,NULL,NULL)').run(key, state);
    return key;
  }
  const a = job([submission], 'RUNNING', null, 1),
    b = job([other], 'QUEUED', { digest }, 2);
  job([other], 'RUNNING', null, 3);
  assert.equal(review(future).state, 'WITHIN_RETENTION_PERIOD');
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(future) });
  const justAfter = future.replace('Z', '1Z');
  assert.equal(review(justAfter).state, 'WITHIN_RETENTION_PERIOD');
  assert.equal(review(future.replace('Z', '0Z')).state, 'WAIT_FOR_JOBS');
  t.mock.timers.tick(1);
  assert.equal(review(justAfter).state, 'WAIT_FOR_JOBS');
  t.mock.timers.reset();
  assert.deepEqual(
    review()
      .activeJobs.map((j) => j.jobId)
      .sort(),
    [a, b].sort(),
  );
  assert.equal(review().state, 'WAIT_FOR_JOBS');
  const finish = store.db.prepare('UPDATE candidate_job_status SET state=? WHERE job=?');
  finish.run('SUCCEEDED', a);
  assert.deepEqual(
    review().activeJobs.map((j) => j.jobId),
    [b],
  );
  finish.run('CANCELLED', b);
  const h = id(),
    caseId = id();
  store.db
    .prepare(
      'INSERT INTO evidence_holds(workspace,meet,case_id,id,revision,record,payload_digest,source_command) VALUES(?,?,?,?,1,?,?,?)',
    )
    .run(workspaceId, meetId, caseId, h, '{}', digest, bytes);
  store.db
    .prepare('INSERT INTO evidence_hold_items(workspace,hold_id,upload_id) VALUES(?,?,?)')
    .run(workspaceId, h, upload.uploadId);
  assert.equal(review().state, 'EVIDENCE_HOLD');
  assert.deepEqual(review().activeHoldIds, [h]);
  store.db
    .prepare(
      'INSERT INTO evidence_holds(workspace,meet,case_id,id,revision,record,payload_digest,source_command) VALUES(?,?,?,?,2,?,?,?)',
    )
    .run(workspaceId, meetId, caseId, h, '{}', digest, bytes);
  assert.equal(review().state, 'RETAIN_VERIFIED_ORIGINAL');
  assert.deepEqual(Buffer.concat([...store.blobs.content(workspaceId, owner, digest).chunks]), bytes);
});
