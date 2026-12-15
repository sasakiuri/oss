// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { BookStatusView } from '../src/client/book-status-view.mjs';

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
