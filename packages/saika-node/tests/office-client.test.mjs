// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';

import { certificatePublicKeySha256 } from '@sasakiuri/saika-protocol/v3-node/tls-identity';

import { openOfficeClient } from '../src/client/office-client.mjs';

import { certificates } from './support/certificates.mjs';
import { workDirectory } from './support/work-dir.mjs';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const meetId = '00000000-0000-4000-8000-000000000002';
const principalId = '00000000-0000-4000-8000-000000000003';
const token = 'a'.repeat(40);

function prepare(t) {
  const dir = workDirectory('office-client');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  certificates(dir);
  writeFileSync(join(dir, 'token'), token + '\n');
  writeFileSync(join(dir, 'short-token'), 'a'.repeat(31));
  writeFileSync(join(dir, 'broken.pem'), 'not a certificate');
  const pin = certificatePublicKeySha256(readFileSync(join(dir, 'server.pem')));
  const enrollment = (extra = {}) => {
    const file = join(dir, 'office.json');
    writeFileSync(
      file,
      JSON.stringify({
        origin: 'https://127.0.0.1:1',
        workspaceId,
        meetId,
        principalId,
        serverPublicKeySha256: pin,
        caFile: 'ca.pem',
        certificateFile: 'client.pem',
        keyFile: 'client.key',
        bearerTokenFile: 'token',
        ...extra,
      }),
    );
    return file;
  };
  return { dir, pin, enrollment };
}

test('the office client opens only a well-formed enrollment and reports its faults in a fixed order', async (t) => {
  const { enrollment } = prepare(t);
  for (const origin of [
    'http://127.0.0.1:1',
    'https://127.0.0.1:1/api',
    'https://user@127.0.0.1:1',
    'https://127.0.0.1:1/?',
  ])
    await assert.rejects(openOfficeClient(enrollment({ origin })), { message: 'Expected an HTTPS origin.' });
  await assert.rejects(openOfficeClient(enrollment({ meetId: 'MEET' })));
  await assert.rejects(openOfficeClient(enrollment({ serverPublicKeySha256: 'A'.repeat(64) })), {
    message: 'Invalid enrolled Node TLS public key digest.',
  });
  await assert.rejects(openOfficeClient(enrollment({ bearerTokenFile: 'short-token' })), {
    message: 'Invalid local bearer credential.',
  });
  await assert.rejects(openOfficeClient(enrollment({ caFile: 'missing.pem' })), { code: 'ENOENT' });
  // The pinned key is checked before the files are read, and the certificate before the bearer token.
  await assert.rejects(openOfficeClient(enrollment({ serverPublicKeySha256: 'A', caFile: 'missing.pem' })), {
    message: 'Invalid enrolled Node TLS public key digest.',
  });
  await assert.rejects(
    openOfficeClient(enrollment({ certificateFile: 'broken.pem', bearerTokenFile: 'short-token' })),
    (error) => error.message !== 'Invalid local bearer credential.',
  );
  const client = await openOfficeClient(enrollment({ origin: 'https://127.0.0.1:1/' }));
  assert.deepEqual(
    { origin: client.origin, workspaceId: client.workspaceId, meetId: client.meetId, principalId: client.principalId },
    { origin: 'https://127.0.0.1:1', workspaceId, meetId, principalId },
  );
});

test('the office client sends the enrolled identity over pinned mutual TLS with a 30 second timeout', async (t) => {
  const { dir, pin, enrollment } = prepare(t);
  const read = (name) => readFileSync(join(dir, name));
  const received = [];
  let reply = { status: 200, body: { wireMajor: 3 } };
  const server = https.createServer(
    { key: read('server.key'), cert: read('server.pem'), ca: read('ca.pem'), requestCert: true },
    (req, res) => {
      received.push({ method: req.method, url: req.url, headers: req.headers });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'https://127.0.0.1:' + server.address().port;

  const original = https.request;
  const requests = [];
  https.request = (url, options) => {
    const req = original(url, options);
    const sent = { url: String(url), options, timeouts: [] };
    const setTimeout = req.setTimeout.bind(req);
    req.setTimeout = (ms, callback) => {
      sent.timeouts.push(ms);
      return setTimeout(ms, callback);
    };
    requests.push(sent);
    return req;
  };
  syncBuiltinESMExports();
  t.after(() => {
    https.request = original;
    syncBuiltinESMExports();
  });

  const client = await openOfficeClient(enrollment({ origin }));
  assert.deepEqual(await client.exchange('capabilities'), { wireMajor: 3 });
  await client.exchange('commands', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
  const [get, post] = requests;
  assert.equal(get.url, origin + '/api/v3/capabilities');
  assert.deepEqual(get.timeouts, [30000]);
  const { checkServerIdentity, ...options } = get.options;
  assert.equal(typeof checkServerIdentity, 'function');
  assert.deepEqual(options, {
    method: 'GET',
    ca: read('ca.pem'),
    cert: read('client.pem'),
    key: read('client.key'),
    agent: false,
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
    headers: { authorization: 'Bearer ' + token, 'If-Saika-Principal': principalId },
  });
  assert.equal(post.options.method, 'POST');
  assert.deepEqual(Object.entries(post.options.headers), [
    ['authorization', 'Bearer ' + token],
    ['If-Saika-Principal', principalId],
    ['content-type', 'application/json'],
  ]);
  assert.equal(received[0].headers.authorization, 'Bearer ' + token);
  assert.equal(received[0].headers['if-saika-principal'], principalId);

  reply = {
    status: 403,
    body: { code: 'ACCESS_DENIED', message: 'Denied', retryable: false, correlationId: workspaceId },
  };
  await assert.rejects(client.exchange('capabilities'), {
    message:
      'Node declined the request (HTTP 403, ACCESS_DENIED). Check the enrollment for this certificate and account before retrying.',
    status: 403,
    code: 'ACCESS_DENIED',
  });

  const other = await openOfficeClient(
    enrollment({ origin, serverPublicKeySha256: pin.replace(/^./, (c) => (c === '0' ? '1' : '0')) }),
  );
  await assert.rejects(other.exchange('capabilities'), {
    message: 'The Node TLS public key differs from the enrolled key.',
  });
});
