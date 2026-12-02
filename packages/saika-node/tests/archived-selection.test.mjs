// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewFiledSelection } from '../src/archived-selection.mjs';

test('a fixed-place selection audit keeps a tie at the boundary unresolved for every ordering', () => {
  const rows = [
    { entryId: 'a', rank: 1 },
    { entryId: 'b', rank: 2 },
    { entryId: 'c', rank: 2 },
    { entryId: 'd', rank: null },
  ];
  for (const order of [rows, [...rows].reverse()]) {
    for (const selected of [
      ['a', 'b'],
      ['a', 'c'],
    ]) {
      assert.equal(reviewFiledSelection(order, 2, selected).reason, 'TIE_AT_CUTOFF');
    }
    assert.equal(reviewFiledSelection(order, 4, ['a', 'b', 'c']).reason, 'INSUFFICIENT_RANKED_ENTRIES');
    assert.equal(reviewFiledSelection(order, 1, ['a']).state, 'CONSISTENT_WITH_ISSUED_RANKS');
    assert.equal(reviewFiledSelection(order, 3, ['c', 'b', 'a']).state, 'CONSISTENT_WITH_ISSUED_RANKS');
    assert.equal(reviewFiledSelection(order, 1, ['d']).state, 'FILED_LIST_DIFFERS');
    assert.equal(reviewFiledSelection(order, 1, ['not-filed']).state, 'FILED_LIST_DIFFERS');
  }
});
