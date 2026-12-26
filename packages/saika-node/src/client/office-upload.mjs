// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

import { validateRecord } from '../wire.mjs';

import { officeBlobLimit } from './office-client.mjs';

export async function measureOriginal(file) {
  const stat = await file.stat();
  if (!stat.isFile() || stat.size > officeBlobLimit)
    throw new Error('Expected a regular source file of at most 512 MiB.');
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of file.createReadStream({ autoClose: false, start: 0 })) {
    size += chunk.length;
    if (size > stat.size) throw new Error('The original changed during reading.');
    hash.update(chunk);
  }
  if (size !== stat.size) throw new Error('The original changed during reading.');
  return { expectedDigest: 'sha256:' + hash.digest('hex'), expectedSize: String(size) };
}

// Allocate reproducible UUIDv8 identifiers for the preparatory steps of one signed-in clerk's command.
function stepId(id, step) {
  const bytes = createHash('sha256')
    .update('saika.receipt-evidence/' + id + '/' + step)
    .digest();
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex', 0, 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function uploadOriginal(
  submitter,
  file,
  source,
  submission,
  scope,
  mediaType,
  stepKey = submission.commandId,
  uploadId = stepId(stepKey, 'upload'),
) {
  const { expectedDigest, expectedSize } = source;
  const upload = async (operation, payload) =>
    submitter.command(
      {
        schemaVersion: '3.0',
        workspaceId: submission.workspaceId,
        operation,
        commandId: stepId(stepKey, operation),
        targetId: uploadId,
        expiresAt: submission.expiresAt,
        payload: { uploadId, ...source, ...payload },
      },
      'blob-uploads',
      uploadId,
    );
  await upload('BeginBlobUpload', { scope, mediaType });
  const get = () => submitter.exchange('resources/blob-uploads/' + uploadId);
  const check = (value) => {
    const session = validateRecord('BlobUploadSession', value);
    if (
      session.uploadId !== uploadId ||
      session.expectedDigest !== expectedDigest ||
      session.expectedSize !== expectedSize ||
      Number(session.acceptedOffset) > Number(expectedSize) ||
      !['OPEN', 'VERIFIED'].includes(session.state) ||
      (session.state === 'VERIFIED' && session.acceptedOffset !== expectedSize)
    )
      throw new Error('The original cannot resume from this upload session.');
    return session;
  };
  let session = check(await get());
  while (Number(session.acceptedOffset) < Number(expectedSize)) {
    const start = Number(session.acceptedOffset);
    const length = Math.min(session.maximumChunkBytes, Number(expectedSize) - start);
    const bytes = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await file.read(bytes, offset, length - offset, start + offset);
      if (!bytesRead) throw new Error('The original changed during upload.');
      offset += bytesRead;
    }
    session = check(
      await submitter.exchange('blob-uploads/' + uploadId + '/content', {
        method: 'PUT',
        body: bytes,
        headers: {
          'content-type': 'application/octet-stream',
          'content-range': `bytes ${start}-${start + length - 1}/${expectedSize}`,
        },
      }),
    );
    if (Number(session.acceptedOffset) < start + length) throw new Error('The Node did not confirm the byte range.');
  }
  if (session.state !== 'VERIFIED') {
    await upload('CompleteBlobUpload', {});
    if (check(await get()).state !== 'VERIFIED') throw new Error('Original verification is incomplete.');
  }
}

/**
 * Measures the local original `filename` and uploads it for the reviewed command `cmd` in `scope` once
 * `classify(source)` accepts it. `classify` throws the desk's own refusal, or returns the media type, the upload ID
 * when the command names one, and the desk's `result` (by default the measured source), which this returns.
 * @param {any} client
 * @param {string} filename
 * @param {any} cmd
 * @param {any} scope
 * @param {(source: { expectedDigest: string, expectedSize: string }) => { mediaType: string, uploadId?: string, result?: any }} classify
 */
export async function attachOriginal(client, filename, cmd, scope, classify) {
  const file = await open(filename, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const source = await measureOriginal(file);
    const { mediaType, uploadId, result = source } = classify(source);
    const stepKey = cmd.commandId + '/' + source.expectedDigest;
    await uploadOriginal(client, file, source, cmd, scope, mediaType, stepKey, uploadId);
    return result;
  } finally {
    await file.close();
  }
}
