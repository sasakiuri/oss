// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import test from 'node:test';

import { readUploadChunk, sendBytes, sendFile } from '../src/http/messages.mjs';
import { json as sendJson, readBody } from '../src/http/routes.mjs';

const json = 'application/json';

function request(headers, ...chunks) {
  const req = new IncomingMessage(new Socket());
  req.headers = { 'content-type': json, ...headers };
  for (const bytes of chunks) req.push(bytes);
  req.push(null);
  return req;
}

test('the body reader counts encoded bytes and accepts exactly the limit', async () => {
  const bytes = Buffer.from('射座');
  const req = request({ 'content-type': 'Application/JSON; charset=UTF-8' }, bytes.subarray(0, 1), bytes.subarray(1));
  assert.deepEqual(await readBody(req, json, bytes.length), bytes);
  assert.deepEqual(await readBody(request({}), json, 0), Buffer.alloc(0));
});

test('content type and encoding are checked before the declared size, without consuming the body', async () => {
  for (const headers of [{ 'content-type': 'text/plain' }, { 'content-encoding': 'gzip' }]) {
    const req = request({ ...headers, 'content-length': '9' }, Buffer.from('data'));
    await assert.rejects(readBody(req, json, 3), { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
    assert.equal(req.readableLength, 4);
    req.destroy();
  }
  const req = request({ 'content-length': '9' }, Buffer.from('data'));
  await assert.rejects(readBody(req, json, 3), { status: 413, code: 'TOO_LARGE' });
  assert.equal(req.readableLength, 4);
  req.destroy();
});

test('an excessive streamed body leaves the connection available for the error response', async () => {
  const req = request({}, Buffer.from('射座'));
  await assert.rejects(readBody(req, json, 5), { status: 413, code: 'TOO_LARGE' });
  assert.equal(req.destroyed, false);
  req.destroy();
});

test('a full upload chunk preserves the offset, total and original bytes', async () => {
  const bytes = Buffer.alloc(1024 * 1024, 0xff);
  const req = request(
    { 'content-type': 'application/octet-stream', 'content-range': 'bytes 1-1048576/1048577' },
    bytes,
  );
  assert.deepEqual(await readUploadChunk(req), { start: 1, total: 1048577, bytes });
});

test('JSON and binary responses keep their cache policies, content types and byte lengths', async (t) => {
  const bytes = Buffer.from([0, 0xff, 1]);
  const server = createServer((req, res) => {
    if (req.url === '/bytes') return sendBytes(res, bytes);
    if (req.url === '/file')
      return sendFile(res, { size: bytes.length, chunks: [bytes.subarray(0, 1), bytes.subarray(1)] });
    return sendJson(res, 200, { ok: true }, 'private, no-cache');
  });
  t.after(() => server[Symbol.asyncDispose]());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = `http://127.0.0.1:${address.port}`;
  const response = await fetch(endpoint);
  assert.equal(response.headers.get('content-type'), json);
  assert.equal(response.headers.get('cache-control'), 'private, no-cache');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(await response.json(), { ok: true });
  for (const path of ['/bytes', '/file']) {
    const result = await fetch(endpoint + path);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('content-type'), 'application/octet-stream');
    assert.equal(result.headers.get('content-length'), String(bytes.length));
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
  }
});
