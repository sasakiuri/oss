// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewFiledSelection, reviewFiledOpeningScores } from '../src/archived-selection.mjs';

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

test('a filed opening score is compared only with the rule for the named next round', () => {
  const rows = [{ entryId: 'a', resultRevisionId: 'v2', reportedTotal: '206.1', rank: 1 }];
  const selected = ['a'];
  const ruleRef = { clause: '4.3' };
  const rules = [
    { roundId: 'round-2', method: 'START_AT_ZERO', ruleRef },
    { roundId: 'round-3', method: 'CARRY_ISSUED_TOTAL', ruleRef },
  ];
  const check = (roundId, openingScores) => reviewFiledOpeningScores(rows, selected, { roundId, openingScores }, rules);
  const score = (initialScoreX10, entryId = 'a') => ({ entryId, initialScoreX10 });
  assert.equal(check('round-2', [score(0)]).state, 'CONSISTENT_WITH_ISSUED_RANKS');
  assert.equal(check('round-3', [score(0)]).state, 'FILED_OPENING_SCORES_DIFFER');
  const carry = check('round-3', [score(2061)]);
  assert.equal(carry.state, 'CONSISTENT_WITH_ISSUED_RANKS');
  assert.equal(carry.openingScores.rows[0].resultRevisionId, 'v2');
  assert.equal(check('round-2', [score(2061)]).state, 'FILED_OPENING_SCORES_DIFFER');
  assert.equal(check('round-4', [score(0)]).reason, 'NO_ADOPTED_OPENING_SCORE_RULE');
  for (const filed of [[], [score(0), score(0)], [score(0, 'unselected')]])
    assert.equal(check('round-2', filed).state, 'FILED_OPENING_SCORES_DIFFER');
});
