// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { certificates } from './support/certificates.mjs';

test('the recipient rechecks a withdrawn edition after a disconnection without reusing its previous validator', async (t) => {
  const { publicationChecks } = await import('../src/publication-status.mjs');
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'saika-publication-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  certificates(dir);
  const file = (name) => join(dir, name);
  const key = (name) => readFileSync(file(name));
  const ids = { workspaceId: randomUUID(), meetId: randomUUID(), principalId: randomUUID() };
  const caps = { ...ids, wireMajor: 3, mode: 'ACTIVE', profileId: randomUUID() };
  const publicationId = randomUUID();
  const notice = {
    publicationId,
    currentStatus: 'CURRENT',
    statusRevision: '2',
    headPublicationId: publicationId,
    confirmedAt: '2026-01-01T10:00:00Z',
  };
  const token = randomUUID();
  let current = notice,
    available = false,
    etag = '"notice-2"',
    stale304 = false;
  const queries = [];
  const server = createServer(
    { ca: key('ca.pem'), cert: key('server.pem'), key: key('server.key'), requestCert: true, rejectUnauthorized: true },
    (req, res) => {
      assert.equal(req.socket.authorized, true);
      assert.equal(req.headers.authorization, 'Bearer ' + token);
      assert.equal(req.headers['if-saika-principal'], ids.principalId);
      if (!available) return req.socket.destroy();
      if (req.url === '/api/v3/capabilities') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(caps));
        return;
      }
      assert.equal(req.url, '/api/v3/publications/' + publicationId + '/status');
      queries.push(req.headers['if-none-match'] ?? null);
      if (stale304 || queries.at(-1) === etag) return res.writeHead(304, { etag }).end();
      res.writeHead(200, { etag, 'content-type': 'application/json' }).end(JSON.stringify(current));
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  writeFileSync(
    file('reader.json'),
    JSON.stringify({
      ...ids,
      origin: 'https://127.0.0.1:' + server.address().port,
      caFile: 'ca.pem',
      certificateFile: 'client.pem',
      keyFile: 'client.key',
      bearerTokenFile: 'token',
    }),
  );
  writeFileSync(file('token'), token);
  writeFileSync(file('notice.json'), JSON.stringify(notice));
  const checks = publicationChecks({
    reader: file('reader.json'),
    publication: publicationId,
    notice: file('notice.json'),
  });
  const next = async () => (await checks.next()).value;
  const first = await next();
  assert.equal(first.verification, 'UNCONFIRMED');
  assert.deepEqual(first.lastKnown, notice);
  assert.equal(first.lastCheckedAt, null);
  available = true;
  assert.deepEqual((await next()).status, notice);
  const unchanged = await next();
  assert.deepEqual(unchanged.status, notice);
  assert.deepEqual(queries, [null, etag]);
  available = false;
  const disconnected = await next();
  assert.equal(disconnected.verification, 'UNCONFIRMED');
  assert.equal(disconnected.status, undefined);
  assert.equal(disconnected.lastCheckedAt, unchanged.checkedAt);
  current = {
    ...notice,
    currentStatus: 'WITHDRAWN',
    statusRevision: '3',
    headPublicationId: null,
    confirmedAt: '2026-01-01T11:00:00Z',
  };
  etag = '"notice-3"';
  available = true;
  stale304 = true;
  const unexpected = await next();
  assert.equal(unexpected.verification, 'UNCONFIRMED');
  assert.deepEqual(unexpected.lastKnown, notice);
  assert.equal(queries.at(-1), null);
  stale304 = false;
  assert.deepEqual((await next()).status, current);
  assert.equal(queries.at(-1), null);
  etag = '"late"';
  const withdrawal = current;
  current = notice;
  assert.equal((await next()).verification, 'UNCONFIRMED');
  current = { ...notice, statusRevision: '3' };
  assert.equal((await next()).verification, 'UNCONFIRMED');
  current = { ...withdrawal, publicationId: randomUUID() };
  assert.equal((await next()).verification, 'UNCONFIRMED');
  current = withdrawal;
  caps.mode = 'REPLAY';
  const archive = await next();
  assert.equal(archive.verification, 'UNCONFIRMED');
  assert.deepEqual(archive.lastKnown, withdrawal);
  await checks.return();
});
