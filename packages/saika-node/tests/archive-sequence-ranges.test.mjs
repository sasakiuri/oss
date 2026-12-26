// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { archiveRecoveryRequest } from '../src/records/archive/archive-sequence-ranges.mjs';

function request(firstSeq, finalSeq, observed) {
  return archiveRecoveryRequest({ firstSeq, finalSeq }, 'archived source', new Map(observed));
}

test('an exact tail, an empty closed interval and sparse 64-bit gaps use inclusive bounds', () => {
  const tail = request('10', '12', [
    ['11', 'b'],
    ['10', 'a'],
  ]);
  assert.equal(tail.state, 'RETRANSMISSION_REQUESTED');
  assert.deepEqual(tail.missingRanges, [{ firstSeq: '12', finalSeq: '12' }]);
  assert.equal(request('10', '9', []).state, 'COMPLETE');
  assert.deepEqual(
    request('1', '9223372036854775807', [
      ['3', 'c'],
      ['6', 'f'],
    ]).missingRanges,
    [
      { firstSeq: '1', finalSeq: '2' },
      { firstSeq: '4', finalSeq: '5' },
      { firstSeq: '7', finalSeq: '9223372036854775807' },
    ],
  );
});
test('a disputed original or a record beyond the signed boundary never closes the collection', () => {
  for (const observed of [
    [['11', null]],
    [
      ['11', 'a'],
      ['12', 'b'],
    ],
  ])
    assert.equal(request('11', '11', observed).state, 'REVIEW_REQUIRED');
});
