// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { BookStatusView } from '../src/client/book-status-view.mjs';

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

for (const individual of [false, true])
  test(`publication reader waits for confirmation on reconnect and renders withdrawal (individual=${individual})`, async (t) => {
    const { bookId, view, viewId } = publication(individual);
    const elements = new Map();
    function element(id) {
      if (!elements.has(id)) elements.set(id, {});
      return elements.get(id);
    }
    const main = { dataset: { book: bookId, view: viewId } };
    let connect, subscription;
    const sockets = [];
    const browser = {
      document: {
        querySelector: (selector) => (selector === 'main' ? main : element(selector)),
        getElementById: element,
      },
      setTimeout(callback) {
        connect = callback;
      },
      setInterval() {},
      requestAnimationFrame(callback) {
        callback();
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
    await import(`../src/book-status-reader.mjs?individual=${individual}`);
    await connect();
    sockets.at(-1).onopen();
    assert.deepEqual(subscription, { type: 'SUBSCRIBE', viewId, generation: view.generation, afterCursor: '0' });
    const frame = (message) => sockets.at(-1).onmessage({ data: JSON.stringify(message) });
    const text = (id) => element(id).textContent;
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
