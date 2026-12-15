// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { startNode } from '../src/main.mjs';
import { openOfficeClient } from '../src/office-client.mjs';
import { registerPublicationSource } from '../src/publication-source.mjs';

import { certificates } from './support/certificates.mjs';

test('the registered publication authority revalidates the live edition and stops serving a replaced source', async (t) => {
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'publication-authority-'));
  const file = (name) => join(dir, name);
  const json = (name, value) => writeFileSync(file(name), JSON.stringify(value));
  const ids = { workspaceId: randomUUID(), meetId: randomUUID(), principalId: randomUUID() };
  const book = randomUUID(),
    foreignBook = randomUUID(),
    supersedingBook = randomUUID();
  const dbPath = file('director.sqlite'),
    token = randomUUID();
  let writer = new DatabaseSync(dbPath),
    server;
  t.after(async () => {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
    writer?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writer.exec(
    'PRAGMA journal_mode=WAL; CREATE TABLE championships(id TEXT PRIMARY KEY); CREATE TABLE results_book_reader_status(championship_id TEXT, publication_id TEXT,current_status TEXT, status_revision TEXT, head_publication_id TEXT)',
  );
  writer.prepare('INSERT INTO championships VALUES(?)').run(ids.meetId);
  const add = writer.prepare('INSERT INTO results_book_reader_status VALUES(?,?,?,?,?)');
  add.run(ids.meetId, book, 'CURRENT', '1', book);
  add.run(randomUUID(), foreignBook, 'CURRENT', '5', foreignBook);
  assert.throws(() => registerPublicationSource(dbPath, randomUUID()), /Championship not found/);
  const source = registerPublicationSource(dbPath, ids.meetId);
  const config = {
    ...ids,
    profileId: randomUUID(),
    mode: 'ACTIVE',
    host: '127.0.0.1',
    port: 0,
    cert: 'server.pem',
    key: 'server.key',
    ca: 'ca.pem',
    database: 'ledger.sqlite',
    grants: 'grants.json',
    blobQuotaBytes: 4096,
    uploadLifetimeMs: 60000,
    directorPublicationSource: source,
  };
  certificates(dir);
  const grant = {
    ...ids,
    permission: 'publication-reader',
    certificateFingerprint256: new X509Certificate(readFileSync(file('client.pem'))).fingerprint256,
    tokenSha256: createHash('sha256').update(token).digest('hex'),
    validFrom: new Date(Date.now() - 60000).toISOString(),
    validUntil: new Date(Date.now() + 600000).toISOString(),
  };
  json('grants.json', [grant]);
  json('node.json', config);
  writeFileSync(file('token'), token);
  server = startNode(file('node.json'));
  await once(server, 'listening');
  json('client.json', {
    ...ids,
    origin: 'https://127.0.0.1:' + server.address().port,
    certificateFile: 'client.pem',
    keyFile: 'client.key',
    caFile: 'ca.pem',
    bearerTokenFile: 'token',
  });
  const c = await openOfficeClient(file('client.json'));
  const path = 'publications/' + book + '/status';
  const read = (etag) =>
    c.exchange(path, { content: 'conditional-json', headers: etag ? { 'if-none-match': etag } : {} });
  const initial = await read();
  assert.equal(initial.value.currentStatus, 'CURRENT');
  assert.deepEqual(
    Object.keys(initial.value).sort(),
    ['publicationId', 'currentStatus', 'headPublicationId', 'statusRevision', 'confirmedAt'].sort(),
  );
  assert.deepEqual((await c.exchange('capabilities')).supportedCommands, []);
  assert.deepEqual(await read(initial.etag), { notModified: true, etag: initial.etag });
  assert.equal((await read('"old", ' + initial.etag)).notModified, true);
  assert.equal((await read('invalid*')).value.currentStatus, 'CURRENT');
  await assert.rejects(c.exchange('publications/' + foreignBook + '/status'), { status: 404 });
  await assert.rejects(c.exchange('publications/' + randomUUID() + '/status'), { status: 404 });
  await assert.rejects(c.exchange('resources/cases'), { status: 404 });
  writer
    .prepare(
      "UPDATE results_book_reader_status SET current_status='WITHDRAWN',status_revision='2',head_publication_id=NULL WHERE publication_id=?",
    )
    .run(book);
  const withdrawn = await read(initial.etag);
  assert.equal(withdrawn.value.currentStatus, 'WITHDRAWN');
  assert.equal(withdrawn.value.headPublicationId, null);
  assert.notEqual(withdrawn.etag, initial.etag);
  assert.deepEqual(await read(withdrawn.etag), { notModified: true, etag: withdrawn.etag });
  writer
    .prepare("UPDATE results_book_reader_status SET status_revision='3',head_publication_id=? WHERE publication_id=?")
    .run(supersedingBook, book);
  add.run(ids.meetId, supersedingBook, 'CURRENT', '3', supersedingBook);
  assert.equal((await read(withdrawn.etag)).value.headPublicationId, supersedingBook);
  json('grants.json', [{ ...grant, permission: 'case-clerk' }]);
  await assert.rejects(read(), { status: 404 });
  json('grants.json', [{ ...grant, revokedAt: new Date().toISOString() }]);
  await assert.rejects(read(), { status: 403 });
  json('grants.json', [grant]);
  writer.close();
  writer = null;
  renameSync(dbPath, file('old.sqlite'));
  copyFileSync(file('old.sqlite'), dbPath);
  await assert.rejects(read(withdrawn.etag), { status: 503, code: 'PUBLICATION_SOURCE_UNAVAILABLE' });
});
