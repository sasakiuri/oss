// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
  fileSourceChange,
  openSourceChanges,
  readSoloSources,
  resolveSampleBinding,
} from '../src/records/personal/solo-source-changes.mjs';

function device() {
  return {
    kind: 'SIMULATOR',
    name: 'Archive input',
    sourceInstanceId: randomUUID(),
    sourceGeneration: randomUUID(),
    streamId: randomUUID(),
  };
}

test('retired data sources keep their own inclusive interval through multiple replacements', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE solo_capture(seq INTEGER PRIMARY KEY)');
  const first = device(),
    second = device(),
    third = device();
  const profile = {
    profileId: randomUUID(),
    device: first,
    segment: {
      segmentId: randomUUID(),
      bindingId: randomUUID(),
      attemptId: randomUUID(),
      sourceInstanceId: first.sourceInstanceId,
      sourceGeneration: first.sourceGeneration,
      streamId: first.streamId,
      firstSeq: '1',
      requirement: 'REQUIRED',
      closureBasisAllowed: ['CAPTURE_BOUNDARY'],
    },
  };
  const config = { workspaceId: randomUUID(), meetId: randomUUID() };
  const sources = () => readSoloSources(db, profile);
  assert.equal(sources().length, 1);
  openSourceChanges(db);
  function order(previousSegmentId, finalSeq, device) {
    return {
      ...config,
      profileId: profile.profileId,
      attemptId: profile.segment.attemptId,
      previousSegmentId,
      finalSeq,
      device,
      changeId: randomUUID(),
    };
  }
  function replace(request) {
    const bytes = Buffer.from(JSON.stringify(request));
    return fileSourceChange(
      db,
      config,
      profile,
      request,
      bytes,
      'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    );
  }
  function locate(input, sequence) {
    return resolveSampleBinding(db, profile, { ...input, sequence, format: 'saika.solo.simulator.v1' });
  }
  const firstChange = order(profile.segment.segmentId, '2', second);
  assert.equal(replace(firstChange), true);
  assert.equal(replace(firstChange), false);
  assert.throws(() => replace({ ...firstChange, finalSeq: '4' }), { code: 'SIMULATOR_CHANGE_CONTENT_CONFLICT' });
  const next = sources()[1].segment;
  assert.throws(() => replace(order(next.segmentId, '0', first)), { code: 'SIMULATOR_SOURCE_ALREADY_ENROLLED' });
  assert.equal(replace(order(next.segmentId, '3', third)), true);
  const current = sources()[2].segment;
  assert.equal(locate(first, '2').offset, 0n);
  assert.equal(locate(second, '3').offset, 2n);
  assert.equal(locate(third, '1').offset, 5n);
  assert.throws(() => locate(second, '4'), { code: 'SIMULATOR_CLOSED_SEGMENT' });
  assert.throws(() => locate(third, '0'), { code: 'INVALID_SOLO_SAMPLE' });
  db.exec('INSERT INTO solo_capture VALUES(1),(3),(5),(6)');
  const [a, b, c] = sources();
  assert.deepEqual(a.missingRanges, [{ firstSeq: '2', finalSeq: '2' }]);
  assert.deepEqual(b.missingRanges, [{ firstSeq: '2', finalSeq: '2' }]);
  assert.equal(c.segment.segmentId, current.segmentId);
  assert.equal(c.observedCount, '1');
});
