// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { attachOriginal } from '../src/client/office-upload.mjs';

import { testDirectory } from './support/work-dir.mjs';

/** An evidence submitter that records its commands and reports every upload as already verified. */
function submitter() {
  /** @type {any[]} */
  const commands = [];
  return {
    commands,
    async command(/** @type {any} */ cmd) {
      commands.push(cmd);
      return { kind: 'blob-uploads', id: cmd.targetId };
    },
    async exchange(/** @type {string} */ path) {
      const begin = commands[0];
      const { uploadId, expectedDigest, expectedSize } = begin.payload;
      assert.equal(path, 'resources/blob-uploads/' + uploadId);
      return {
        uploadId,
        expectedDigest,
        expectedSize,
        acceptedOffset: expectedSize,
        maximumChunkBytes: 1024,
        state: 'VERIFIED',
        expiresAt: begin.expiresAt,
        contentPath: `/api/v3/blob-uploads/${uploadId}/content`,
      };
    },
  };
}

test('a desk attaches a local original only after its own check accepts the measured file', async (t) => {
  const file = join(testDirectory(t, 'office-upload'), 'original.pdf');
  const bytes = Buffer.from('signed original');
  writeFileSync(file, bytes);
  const source = {
    expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    expectedSize: String(bytes.length),
  };
  const cmd = {
    commandId: randomUUID(),
    workspaceId: randomUUID(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  const scope = { meetId: randomUUID(), coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };

  const refused = submitter();
  await assert.rejects(
    attachOriginal(refused, file, cmd, scope, (measured) => {
      assert.deepEqual(measured, source);
      throw new Error('The original is not listed in the reviewed command.');
    }),
    /not listed in the reviewed command/,
  );
  assert.deepEqual(refused.commands, []);

  const accepted = submitter();
  assert.deepEqual(await attachOriginal(accepted, file, cmd, scope, () => ({ mediaType: 'application/pdf' })), source);
  const [begin] = accepted.commands;
  assert.equal(accepted.commands.length, 1);
  assert.equal(begin.operation, 'BeginBlobUpload');
  assert.deepEqual(begin.payload, { uploadId: begin.targetId, ...source, scope, mediaType: 'application/pdf' });

  // A command that names its upload, and a desk result other than the measured source.
  const named = submitter();
  const uploadId = randomUUID();
  const result = await attachOriginal(named, file, cmd, scope, () => ({
    mediaType: 'text/plain',
    uploadId,
    result: 'kept',
  }));
  assert.equal(result, 'kept');
  assert.equal(named.commands[0].targetId, uploadId);
  // Retrying the same attachment repeats the same step command IDs.
  const again = submitter();
  await attachOriginal(again, file, cmd, scope, () => ({ mediaType: 'application/pdf' }));
  assert.equal(again.commands[0].commandId, begin.commandId);
});
