// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { VenueDataDispatch } from '../src/venue-sync/dispatch.mjs';

test('office notices and replay each get service while both queues remain ready', () => {
  const sent = [];
  const dispatch = new VenueDataDispatch((frame) => sent.push(frame));
  const enqueue = (kind, key) => dispatch.offer(kind, { channel: key, bytes: Buffer.from(key) });
  for (let n = 0; n < 12; n++) {
    enqueue('notice', 'new/' + n);
    enqueue('record', 'old/' + n);
  }
  for (let n = 0; n < 12; n++) dispatch.drain();
  assert.deepEqual(
    sent.map(({ channel }) => channel.split('/')[0]),
    ['new', 'new', 'new', 'old', 'new', 'new', 'new', 'old', 'new', 'new', 'new', 'old'],
  );
  while (dispatch.drain()) {}
  assert.equal(sent.length, 24);
});

test('one outstanding record per route and one replaceable notice per route bound the two queues', () => {
  const sent = [];
  const dispatch = new VenueDataDispatch((frame) => sent.push(frame));
  const frame = (seq) => ({ channel: 'desk/notice', bytes: Buffer.from(String(seq)) });
  assert.equal(dispatch.offer('notice', frame(1)), true);
  assert.equal(dispatch.offer('notice', frame(2)), true);
  assert.equal(dispatch.offer('record', { channel: 'desk/record', bytes: Buffer.from('a') }), true);
  assert.equal(dispatch.offer('record', { channel: 'desk/record', bytes: Buffer.from('b') }), false);
  assert.equal(dispatch.drain(), true);
  assert.equal(dispatch.drain(), true);
  assert.equal(dispatch.drain(), false);
  assert.deepEqual(
    sent.map((f) => f.bytes.toString()),
    ['2', 'a'],
  );
});
