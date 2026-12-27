// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import WebSocket from 'ws';

import { startBookStatusDisplay } from '../src/book-status-display.mjs';
import { BookStatusView } from '../src/client/book-status-view.mjs';
import { registerPublicationSource } from '../src/records/results/director-publication-source.mjs';

import { certificates } from './support/certificates.mjs';
import { httpsCall } from './support/node-harness.mjs';
import { workDirectory } from './support/work-dir.mjs';

test('a book reader can catch up from its snapshot and sees a reset after retention or access changes', () => {
  const bookId = randomUUID();
  let now = 0;
  const view = new BookStatusView(bookId, () => now);
  const record = (revision, currentStatus = 'CURRENT') => ({
    edition: '2',
    statusRevision: String(revision),
    currentStatus,
    headPublicationId: currentStatus === 'CURRENT' ? bookId : null,
  });
  view.update(record(1));
  const first = view.snapshot();
  view.update(record(2, 'WITHDRAWN'));
  const changes = view.resume(first.generation, first.cursor);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].fromCursor, first.cursor);
  assert.equal(changes[0].changes[0].data.currentPublicationStatus, 'WITHDRAWN');
  assert.equal(view.heartbeat().highWatermark, changes[0].toCursor);
  assert.deepEqual(view.resume(first.generation, changes[0].toCursor), []);
  now += 600001;
  assert.equal(view.resume(first.generation, first.cursor).reason, 'CURSOR_EXPIRED');
  view.newGeneration();
  assert.equal(view.resume(first.generation, first.cursor).reason, 'GENERATION_CHANGED');
  assert.equal(view.snapshot().currentPublicationStatus, 'WITHDRAWN');
});

test('an unavailable or regressing publication register marks the existing edition as stale', () => {
  const bookId = randomUUID();
  const v = new BookStatusView(bookId);
  assert.equal(v.update(null), null);
  assert.equal(v.snapshot(), null);
  const state = { edition: '4', statusRevision: '5', currentStatus: 'CURRENT', headPublicationId: bookId };
  v.update(state);
  v.update({ ...state, statusRevision: '3' });
  assert.equal(v.snapshot().freshness, 'STALE');
  assert.equal(v.snapshot().publicationRevision, '5');
  assert.equal(v.update({ ...state, currentStatus: 'WITHDRAWN', headPublicationId: null }), null);
  v.update(state);
  assert.equal(v.snapshot().freshness, 'LIVE');
  assert.equal(v.update(state), null);
});

test('a viewer more than 256 changes behind receives a snapshot reset', () => {
  const bookId = randomUUID(),
    v = new BookStatusView(bookId);
  const push = (rev) =>
    v.update({
      edition: '1',
      statusRevision: String(rev),
      currentStatus: 'SUPERSEDED',
      headPublicationId: randomUUID(),
    });
  push(1);
  const snapshot = v.snapshot();
  for (let i = 2; i <= 257; i++) push(i);
  assert.equal(v.resume(snapshot.generation, snapshot.cursor).length, 256);
  push(258);
  assert.equal(v.resume(snapshot.generation, snapshot.cursor).reason, 'CLIENT_TOO_SLOW');
  assert.equal(v.snapshot().publicationRevision, '258');
});

test('an individual subscription identifies its own certified result and clears the total on withdrawal', () => {
  const bookId = randomUUID();
  const attempt = {
    attemptId: randomUUID(),
    cellId: randomUUID(),
    eventId: randomUUID(),
    participantId: randomUUID(),
    resultId: randomUUID(),
    totalScore: 523,
  };
  const view = new BookStatusView(bookId, undefined, attempt);
  view.update({ edition: '1', statusRevision: '1', currentStatus: 'CURRENT', headPublicationId: bookId });
  const first = view.snapshot();
  assert.equal(first.viewId, attempt.attemptId);
  assert.equal(first.data.publicationId, bookId);
  assert.deepEqual(first.data.attempt, attempt);
  const delta = view.update({ edition: '1', statusRevision: '2', currentStatus: 'WITHDRAWN', headPublicationId: null });
  assert.equal(delta.changes[0].entityType, 'CERTIFIED_ATTEMPT_RESULT');
  assert.deepEqual(delta.changes[0].data.attempt, { ...attempt, totalScore: null });
  assert.equal(view.snapshot().data.attempt.totalScore, null);
});

test('rejects ambiguous display configuration without including JSON excerpts', (t) => {
  const directory = workDirectory('display-config');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'display.json');
  writeFileSync(file, '{"viewerFingerprints":"private","viewer\\u0046ingerprints":"other"}');
  assert.throws(() => startBookStatusDisplay(file), /unique property names/);
  writeFileSync(file, 'private diagnostic content');
  assert.throws(
    () => startBookStatusDisplay(file),
    (error) => {
      assert.equal(error.name, 'SyntaxError');
      assert.doesNotMatch(error.message, /private|diagnostic/);
      return true;
    },
  );
});

async function display(t) {
  const directory = workDirectory('display');
  const file = (name) => join(directory, name);
  const json = (name, value) => writeFileSync(file(name), JSON.stringify(value));
  const database = file('director.sqlite');
  const db = new DatabaseSync(database);
  let running;
  t.after(async () => {
    if (running) {
      const closed = once(running.server, 'close');
      running.close();
      await closed;
    }
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const meet = randomUUID(),
    book = randomUUID();
  db.exec(`CREATE TABLE championships(id TEXT PRIMARY KEY);
 CREATE TABLE results_book_reader_status(championship_id TEXT,publication_id TEXT,current_status TEXT,status_revision TEXT,head_publication_id TEXT);
 CREATE TABLE results_book_versions(id TEXT,championship_id TEXT,version_number INTEGER)`);
  db.prepare('INSERT INTO championships VALUES(?)').run(meet);
  db.prepare('INSERT INTO results_book_reader_status VALUES(?,?,?,?,?)').run(meet, book, 'CURRENT', '1', book);
  db.prepare('INSERT INTO results_book_versions VALUES(?,?,?)').run(book, meet, 1);
  certificates(directory);
  const identity = {
    ca: readFileSync(file('ca.pem')),
    cert: readFileSync(file('client.pem')),
    key: readFileSync(file('client.key')),
  };
  json('viewers.json', [new X509Certificate(identity.cert).fingerprint256]);
  json('display.json', {
    publicationId: book,
    directorPublicationSource: registerPublicationSource(database, meet),
    viewerFingerprints: 'viewers.json',
    port: 0,
    ca: 'ca.pem',
    cert: 'server.pem',
    key: 'server.key',
  });
  running = startBookStatusDisplay(file('display.json'));
  await once(running.server, 'listening');
  const port = running.server.address().port;
  return {
    book,
    snapshot: () => httpsCall({ port, directory, bearer: 'unused' }, 'GET', '/views/' + book + '/snapshot'),
    revoke: () => json('viewers.json', []),
    corrupt: () => writeFileSync(file('viewers.json'), '['),
    restore: () => json('viewers.json', [new X509Certificate(identity.cert).fingerprint256]),
    async connect() {
      const socket = new WebSocket('wss://127.0.0.1:' + port + '/subscriptions', identity);
      await once(socket, 'open');
      return socket;
    },
  };
}

test('a revoked viewer cannot resume between the TLS handshake and subscription', { timeout: 30000 }, async (t) => {
  const service = await display(t);
  const { generation, cursor, viewId } = (await service.snapshot()).body;
  const socket = await service.connect();
  const first = once(socket, 'message');
  const closed = once(socket, 'close');
  service.corrupt();
  socket.send(JSON.stringify({ type: 'SUBSCRIBE', generation, viewId, afterCursor: cursor }));
  assert.deepEqual(JSON.parse((await first)[0].toString()), { type: 'RESET_REQUIRED', viewId, reason: 'ACL_CHANGED' });
  assert.equal((await closed)[0], 1008);
  assert.equal((await service.snapshot()).status, 403);
  service.restore();
  const restored = await service.snapshot();
  assert.equal(restored.status, 200);
  assert.notEqual(restored.body.generation, generation);
});

test('a subscription with conflicting view identifiers cannot start a stream', { timeout: 30000 }, async (t) => {
  const service = await display(t);
  const { generation, cursor, viewId } = (await service.snapshot()).body;
  const socket = await service.connect();
  const result = Promise.race([once(socket, 'message'), once(socket, 'close')]);
  const valid = JSON.stringify({ type: 'SUBSCRIBE', generation, viewId, afterCursor: cursor });
  socket.send(`{"viewId":"${randomUUID()}",${valid.slice(1)}`);
  assert.equal((await result)[0], 1008);
});

test(
  'the display subscribes to the assigned snapshot and resets when access changes',
  { timeout: 30000 },
  async (t) => {
    const service = await display(t);
    const response = await service.snapshot();
    assert.equal(response.status, 200);
    const { generation, cursor, viewId } = response.body;
    assert.equal(viewId, service.book);
    const subscribe = { type: 'SUBSCRIBE', generation, viewId, afterCursor: cursor };
    const read = async (socket) => JSON.parse((await once(socket, 'message'))[0].toString());
    const other = await service.connect();
    const rejected = once(other, 'close');
    other.send(JSON.stringify({ ...subscribe, viewId: randomUUID() }));
    assert.equal((await rejected)[0], 1008);
    const old = await service.connect();
    const reset = read(old),
      closed = once(old, 'close');
    old.send(JSON.stringify({ ...subscribe, generation: randomUUID() }));
    assert.deepEqual(await reset, { type: 'RESET_REQUIRED', viewId, reason: 'GENERATION_CHANGED' });
    assert.equal((await closed)[0], 1000);
    const active = await service.connect();
    const first = read(active);
    active.send(JSON.stringify(subscribe));
    const { serverRecordedAt, ...heartbeat } = await first;
    assert.ok(Number.isFinite(Date.parse(serverRecordedAt)));
    assert.deepEqual(heartbeat, { type: 'HEARTBEAT', viewId, generation, highWatermark: cursor });
    const removed = read(active),
      ended = once(active, 'close');
    service.revoke();
    assert.equal((await service.snapshot()).status, 403);
    assert.deepEqual(await removed, { type: 'RESET_REQUIRED', viewId, reason: 'ACL_CHANGED' });
    assert.equal((await ended)[0], 1008);
  },
);
