// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { readSnapshot, readUpdate } from '../src/book-status-reader.mjs';
import { BookStatusView } from '../src/client/book-status-view.mjs';
import { validateRecord } from '../src/wire.mjs';

function publication(individual) {
  const bookId = randomUUID();
  const attempt = individual
    ? {
        attemptId: randomUUID(),
        cellId: randomUUID(),
        eventId: randomUUID(),
        participantId: randomUUID(),
        resultId: randomUUID(),
        totalScore: 523,
      }
    : null;
  const view = new BookStatusView(bookId, undefined, attempt);
  view.update({ edition: '1', statusRevision: '1', currentStatus: 'CURRENT', headPublicationId: bookId });
  return { bookId, view, viewId: view.id };
}

const withdrawn = { edition: '1', statusRevision: '2', currentStatus: 'WITHDRAWN', headPublicationId: null };

test('publication counters keep the exact signed 64-bit wire boundary in snapshots and deltas', () => {
  const target = publication(false);
  const limit = '9223372036854775807';
  const overflow = '9223372036854775808';
  const snapshot = { ...target.view.snapshot(), resultRevision: limit, cursor: '9223372036854775806' };
  const current = readSnapshot(target, validateRecord('Snapshot', snapshot));
  const delta = { ...target.view.update(null), fromCursor: snapshot.cursor, toCursor: limit, resultRevision: limit };
  delta.changes[0].data.publicationRevision = limit;
  const next = readUpdate(target, current, validateRecord('Delta', delta));
  assert.equal(next.cursor, limit);
  for (const key of ['cursor', 'resultRevision', 'publicationRevision']) {
    const message = { ...snapshot, [key]: overflow };
    assert.throws(() => validateRecord('Snapshot', message));
    assert.throws(() => readSnapshot(target, message));
  }
  assert.throws(() => readUpdate(target, next, { ...delta, fromCursor: limit, toCursor: overflow }));
  delta.changes[0].data.publicationRevision = overflow;
  assert.throws(() => readUpdate(target, current, delta));
});

test('only reconciled snapshots with canonical wire IDs can confirm publication', () => {
  const target = publication(false);
  const snapshot = target.view.snapshot();
  for (const completeness of [undefined, 'INCOMPLETE', 'EXCEPTION'])
    assert.throws(() => readSnapshot(target, { ...snapshot, completeness }));
  assert.throws(() => readSnapshot(target, { ...snapshot, generation: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }));
});

test('a malformed confirmation cannot renew the display heartbeat', () => {
  const target = publication(false);
  const current = readSnapshot(target, target.view.snapshot());
  const heartbeat = target.view.heartbeat();
  for (const patch of [
    { serverRecordedAt: undefined },
    { serverRecordedAt: '2026-02-30T00:00:00Z' },
    { serverRecordedAt: '2026-04-02T12:00:00+09:00' },
    { changes: [] },
  ]) {
    const message = { ...heartbeat, ...patch };
    assert.throws(() => validateRecord('Heartbeat', message));
    assert.throws(() => readUpdate(target, current, message));
  }
  const valid = { ...heartbeat, serverRecordedAt: '2024-02-29T20:00:00.123456Z' };
  assert.equal(readUpdate(target, current, validateRecord('Heartbeat', valid)), current);
});

for (const field of ['cellId', 'eventId', 'participantId', 'resultId', 'totalScore'])
  test(`an individual reader rejects a change of ${field} within the same certified edition`, () => {
    const target = publication(true);
    const current = readSnapshot(target, target.view.snapshot());
    const stale = target.view.update(null);
    const update = structuredClone(stale);
    update.changes[0].data.attempt[field] = field === 'totalScore' ? 521 : randomUUID();
    assert.throws(() => readUpdate(target, current, update));
    update.changes[0].data.publicationRevision = '2';
    assert.throws(() => readUpdate(target, current, update));
    const previous = readUpdate(target, current, stale);
    const next = readUpdate(target, previous, target.view.update(withdrawn));
    assert.deepEqual(next.attempt, { ...current.attempt, totalScore: null });
  });

test('a book reader refuses individual result data and unknown control frames in the delta stream', () => {
  const target = publication(false);
  const snapshot = target.view.snapshot();
  const current = readSnapshot(target, snapshot);
  const delta = target.view.update(null);
  assert.throws(() => readUpdate(target, current, { ...delta, type: 'UNKNOWN' }));
  const attempt = publication(true).view.snapshot().data.attempt;
  snapshot.data.attempt = attempt;
  assert.throws(() => readSnapshot(target, snapshot));
  delta.changes[0].data.attempt = attempt;
  assert.throws(() => readUpdate(target, current, delta));
});

async function openReader(t, individual) {
  const { bookId, view, viewId } = publication(individual);
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {});
    return elements.get(id);
  }
  const main = { dataset: { book: bookId, view: viewId } };
  let connect, subscription, draw, checkTimeout;
  const clock = { now: 0 };
  const sockets = [];
  const browser = {
    document: {
      querySelector: (selector) => (selector === 'main' ? main : element(selector)),
      getElementById: element,
    },
    setTimeout(callback) {
      connect = callback;
    },
    performance: { now: () => clock.now },
    setInterval(callback) {
      checkTimeout = callback;
    },
    requestAnimationFrame(callback) {
      draw = callback;
    },
    fetch: async () => ({ ok: true, json: async () => view.snapshot() }),
    location: { host: 'example.test' },
    WebSocket: class {
      constructor() {
        sockets.push(this);
      }
      close() {}
      send(message) {
        subscription = JSON.parse(message);
      }
    },
  };
  for (const [key, value] of Object.entries(browser)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  await import(`../src/book-status-reader.mjs?view=${viewId}`);
  await connect();
  sockets.at(-1).onopen();
  assert.deepEqual(subscription, { type: 'SUBSCRIBE', viewId, generation: view.generation, afterCursor: '0' });
  const paint = () => {
    const callback = draw;
    draw = undefined;
    callback?.();
  };
  const frame = (message, defer = false) => {
    sockets.at(-1).onmessage({ data: JSON.stringify(message) });
    if (!defer) paint();
  };
  const text = (id) => element(id).textContent;
  return { view, sockets, connect: () => connect(), frame, text, clock, checkTimeout, paint };
}

for (const individual of [false, true])
  test(`publication reader waits for confirmation on reconnect and renders withdrawal (individual=${individual})`, async (t) => {
    const { view, sockets, connect, frame, text } = await openReader(t, individual);
    assert.equal(text('publication'), 'CURRENT (last known)');
    frame(view.heartbeat());
    assert.equal(text('publication'), 'CURRENT');
    if (individual) assert.equal(text('total'), 523);
    sockets.at(-1).onclose({ code: 1006 });
    await connect();
    sockets.at(-1).onopen();
    assert.equal(sockets.length, 2);
    assert.equal(text('publication'), 'CURRENT (last known)');
    frame(view.update(withdrawn));
    assert.equal(text('publication'), 'WITHDRAWN (last known)');
    if (individual) assert.equal(text('total'), '—');
    frame(view.heartbeat());
    assert.equal(text('publication'), 'WITHDRAWN');
    frame({ ...view.heartbeat(), highWatermark: '0' });
    assert.equal(text('connection'), 'Revision missing · rechecking the publication register');
  });

for (const fault of ['missing revision', 'unusable delta'])
  test(`the reader obtains a new snapshot instead of replaying the same cursor (${fault})`, async (t) => {
    const { view, sockets, connect, frame, text } = await openReader(t, true);
    frame(view.heartbeat());
    assert.equal(text('total'), 523);
    const delta = view.update(withdrawn);
    if (fault === 'missing revision') frame(view.heartbeat());
    else frame({ ...delta, changes: [] });
    assert.equal(text('publication'), 'CURRENT (last known)');

    await connect();
    sockets.at(-1).onopen();
    assert.equal(text('publication'), 'WITHDRAWN (last known)');
    assert.equal(text('total'), '—');
    frame(view.heartbeat());
    assert.equal(text('publication'), 'WITHDRAWN');
  });

test('refreshing a subscription cannot replace the accepted assignment or go back within a generation', () => {
  const target = publication(true);
  const old = target.view.snapshot();
  target.view.update(null);
  const latest = target.view.snapshot();
  const current = readSnapshot(target, latest);
  assert.deepEqual(readSnapshot(target, latest, current), current);
  assert.throws(() => readSnapshot(target, old, current));
  assert.throws(() => readSnapshot(target, { ...latest, freshness: 'LIVE' }, current));
  assert.throws(() => readSnapshot(target, { ...latest, resultRevision: '2' }, current));
  assert.throws(() => readSnapshot(target, { ...latest, publicationRevision: '2' }, current));
  const replacement = structuredClone(latest);
  replacement.cursor = '2';
  replacement.data.attempt.participantId = randomUUID();
  assert.throws(() => readSnapshot(target, replacement, current));
  target.view.newGeneration();
  assert.equal(readSnapshot(target, target.view.snapshot(), current).cursor, '0');
});

test('a queued heartbeat cannot confirm the display after fifteen seconds without a new message', async (t) => {
  const { view, sockets, connect, frame, text, clock, paint } = await openReader(t, true);
  frame(view.heartbeat(), true);
  clock.now = 15_000;
  paint();
  assert.equal(text('publication'), 'CURRENT (last known)');
  assert.equal(text('connection'), 'No recent confirmation · last known status');
  await connect();
  sockets.at(-1).onopen();
  frame(view.heartbeat());
  assert.equal(text('publication'), 'CURRENT');
});

test('the heartbeat deadline follows the most recently received valid confirmation in a render batch', async (t) => {
  const { view, frame, text, clock, checkTimeout, paint } = await openReader(t, false);
  frame(view.heartbeat(), true);
  clock.now = 5000;
  frame(view.heartbeat(), true);
  clock.now = 19_999;
  paint();
  assert.equal(text('publication'), 'CURRENT');
  clock.now++;
  checkTimeout();
  assert.equal(text('publication'), 'CURRENT (last known)');
});

for (const individual of [false, true])
  test(`publication reader rejects inconsistent revisions and accepts changing freshness (individual=${individual})`, () => {
    const { bookId, view, viewId } = publication(individual);
    const target = { bookId, viewId };
    const snapshot = view.snapshot();
    const current = readSnapshot(target, snapshot);
    assert.throws(() => readSnapshot({ ...target, bookId: randomUUID() }, snapshot));
    assert.throws(() => readSnapshot({ ...target, viewId: randomUUID() }, snapshot));
    assert.equal(readUpdate(target, current, view.heartbeat()), current);
    const stale = view.update(null);
    assert.throws(() => readUpdate(target, current, { ...stale, generation: randomUUID() }));
    assert.throws(() => readUpdate(target, current, { ...stale, toCursor: '2' }));
    assert.throws(() => readUpdate(target, current, view.heartbeat()));
    const next = readUpdate(target, current, stale);
    assert.equal(next.freshness, 'STALE');
    assert.throws(() => readUpdate(target, next, stale));
    const withdrawal = view.update(withdrawn);
    function altered(patch) {
      const delta = structuredClone(withdrawal);
      Object.assign(delta.changes[0].data, patch);
      return () => readUpdate(target, next, delta);
    }
    assert.throws(altered({ publicationRevision: '1' }));
    assert.throws(altered({ publicationRevision: '1', currentPublicationStatus: 'CURRENT' }));
    assert.throws(altered({ publicationRevision: '0' }));
    if (individual) assert.throws(altered({ attempt: current.attempt }));
    const last = readUpdate(target, next, withdrawal);
    assert.equal(last.currentPublicationStatus, 'WITHDRAWN');
    assert.equal(last.freshness, 'LIVE');
    if (individual) assert.equal(last.attempt.totalScore, null);
  });
