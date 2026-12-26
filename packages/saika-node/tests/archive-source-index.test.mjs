// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { verifyFiledSourceIndex } from '../src/archive-source-index.mjs';
import { ApiError } from '../src/wire.mjs';

const digest = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

test('checks every signed excerpt against its exact range in the retained original', async () => {
  const actor = { workspaceId: randomUUID(), venueId: randomUUID(), principalId: randomUUID() };
  const scope = { meetId: randomUUID() };
  const original = Buffer.from('Ledger\nA\tform-one\nB\tform-two\n');
  const documentDigest = digest(original);
  const spans = ['A\tform-one', 'B\tform-two'].map((text) => ({
    offset: original.indexOf(text),
    length: text.length,
    digest: digest(text),
  }));
  const records = spans.map((excerpt, i) => ({ key: [i + 1], revisionDigest: digest('edition'), excerpt }));
  const document = {
    workspaceId: actor.workspaceId,
    meetId: scope.meetId,
    venueId: actor.venueId,
    routeId: randomUUID(),
    routeEpoch: randomUUID(),
    deliveryId: randomUUID(),
    installation: randomUUID(),
    generation: randomUUID(),
    semanticRevision: 'one',
    documentDigest,
    records,
  };
  async function check() {
    const bytes = Buffer.from(JSON.stringify({ document, signature: 'Test signature' }));
    const indexDigest = digest(bytes);
    const venues = {
      config: {
        venueRecordKeys: {
          verifySourceIndex(index) {
            assert.deepEqual(index.document, document);
          },
        },
      },
      blobs: {
        content(workspace, principal, hash, context, type) {
          assert.equal(workspace, actor.workspaceId);
          assert.equal(principal, actor.principalId);
          assert.deepEqual(context, scope);
          if (hash === indexDigest && type === 'application/vnd.saika.archived-record-index+json')
            return { size: bytes.length, chunks: [bytes] };
          if (hash === documentDigest && type === undefined)
            return {
              size: original.length,
              chunks: [original.subarray(0, 11), original.subarray(11, 19), original.subarray(19)],
            };
          throw new ApiError(404, 'NOT_FOUND');
        },
      },
    };
    const input = { sourceArtifactDigest: documentDigest, evidenceRefs: [{ kind: 'DOCUMENT', digest: indexDigest }] };
    assert.equal(await verifyFiledSourceIndex(venues, actor, scope, input), indexDigest);
  }
  await check();
  spans[1].offset++;
  await assert.rejects(check(), { code: 'ARCHIVE_SOURCE_EXCERPT_INVALID' });
  spans[1].offset = spans[0].offset;
  await assert.rejects(check(), { code: 'ARCHIVE_SOURCE_EXCERPT_INVALID' });
  spans[1].offset = original.length;
  await assert.rejects(check(), { code: 'ARCHIVE_SOURCE_EXCERPT_INVALID' });
});
