// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  draftRankedSelection,
  reviewFiledSelection,
  reviewFiledOpeningScores,
  reviewFiledReplacement,
} from '../src/records/archive/archived-selection.mjs';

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
  assert.equal(
    reviewFiledOpeningScores(rows, selected, { roundId: 'round-2', openingScores: [score(0)] }, rules, 'round-3')
      .reason,
    'FILED_DESTINATION_ROUNDS_DIFFER',
  );
  assert.equal(
    reviewFiledOpeningScores(rows, ['unknown'], { roundId: 'round-2', openingScores: [score(0, 'unknown')] }, rules)
      .reason,
    'OPENING_SCORE_ENTRY_NOT_ISSUED',
  );
  assert.deepEqual(reviewFiledSelection(rows, 1, selected).filedResultRevisions, [
    { entryId: 'a', resultRevisionId: 'v2' },
  ]);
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

test('checks the submitted vacancy or substitute against the original paper and the adopted terms', () => {
  const rows = [
    { entryId: 'a', rank: 1 },
    { entryId: 'b', rank: 2 },
    { entryId: 'c', rank: 3 },
    { entryId: 'd', rank: 4 },
    { entryId: 'e', rank: null },
  ];
  const review = (after, mode = 'NEXT_ISSUED_RANK', when = 'TIMELY', ranked = rows) =>
    reviewFiledReplacement(ranked, ['b', 'a'], after, 'b', mode, when);
  assert.equal(review(['a', 'c']).state, 'SUBSTITUTE_VERIFIED');
  assert.equal(review(['a']).state, 'VACANCY_VERIFIED');
  assert.equal(review(['a', 'c'], 'NO_SUBSTITUTION').reason, 'SUBSTITUTION_NOT_PERMITTED');
  assert.equal(review(['a', 'c'], 'NEXT_ISSUED_RANK', 'LATE').reason, 'SUBSTITUTION_OUTSIDE_DEADLINE');
  assert.equal(review(['a', 'd']).reason, 'SUBMITTED_RANK_DIFFERS');
  assert.equal(review(['c', 'd']).reason, 'RETAINED_ENTRIES_DIFFER');
  assert.equal(review(['a', 'b']).reason, 'WITHDRAWN_ENTRY_RETAINED');
  assert.equal(review(['a', 'e']).reason, 'SUBMITTED_RANK_DIFFERS');
  assert.equal(
    review(['a', 'c'], 'NEXT_ISSUED_RANK', 'TIMELY', [...rows, { entryId: 'f', rank: 3 }]).reason,
    'SUBSTITUTE_RANK_TIED',
  );
  assert.equal(review(['a'], 'NO_SUBSTITUTION', 'REVIEW_REQUIRED').reason, 'FILING_TIME_UNRESOLVED');
});

test('a roster draft uses the issued order, result revisions and the adopted rule for its destination', () => {
  const rows = [
    { entryId: 'b', rank: 2, resultRevisionId: 'rev-b', reportedTotal: '91.0' },
    { entryId: 'a', rank: 1, resultRevisionId: 'rev-a', reportedTotal: '92.1' },
    { entryId: 'c', rank: null, resultRevisionId: 'rev-c', reportedTotal: '0.0' },
  ];
  const terms = {
    places: 2,
    openingScoreRules: [
      { roundId: 'reset', method: 'START_AT_ZERO', ruleRef: { clause: 'A' } },
      { roundId: 'carry', method: 'CARRY_ISSUED_TOTAL', ruleRef: { clause: 'B' } },
    ],
  };
  const drafted = draftRankedSelection(rows, terms, 'carry');
  assert.deepEqual(drafted.entryIds, ['a', 'b']);
  assert.deepEqual(drafted.sourceRevisions, ['rev-a', 'rev-b']);
  assert.deepEqual(drafted.nextRound.openingScores, [
    { entryId: 'a', initialScoreX10: 921 },
    { entryId: 'b', initialScoreX10: 910 },
  ]);
  assert.deepEqual(
    draftRankedSelection(rows, terms, 'reset').nextRound.openingScores.map((r) => r.initialScoreX10),
    [0, 0],
  );
  for (const [result, reason] of [
    [draftRankedSelection(rows, terms, 'absent'), 'NO_ADOPTED_OPENING_SCORE_RULE'],
    [draftRankedSelection(rows.slice(1), terms, 'carry'), 'INSUFFICIENT_RANKED_ENTRIES'],
    [draftRankedSelection([...rows, { ...rows[0], entryId: 'd' }], terms, 'carry'), 'TIE_AT_CUTOFF'],
  ]) {
    assert.equal(result.reason, reason);
    assert.equal(result.entryIds, undefined);
  }
});
