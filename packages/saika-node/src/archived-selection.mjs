// SPDX-License-Identifier: MIT

export function reviewFiledSelection(rows, places, selected) {
  const ranks = new Map();
  let ranked = 0,
    within = 0;
  for (const { entryId, rank } of rows) {
    if (ranks.has(entryId)) throw new Error('Duplicate entry in issued standings');
    ranks.set(entryId, rank);
    if (rank !== null) {
      ranked++;
      if (rank <= places) within++;
    }
  }
  const counts = { places, ranked, submitted: selected.length };
  if (ranked < places) return { ...counts, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'INSUFFICIENT_RANKED_ENTRIES' };
  if (within > places) return { ...counts, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'TIE_AT_CUTOFF' };
  const matches =
    selected.length === places &&
    selected.every((id) => {
      const rank = ranks.get(id);
      return rank != null && rank <= places;
    });
  return { ...counts, state: matches ? 'CONSISTENT_WITH_ISSUED_RANKS' : 'FILED_LIST_DIFFERS' };
}

// Selection has already been checked against the sealed qualification table.
export function reviewFiledOpeningScores(rows, selected, { roundId, openingScores }, rules = []) {
  const rule = rules.find((item) => item.roundId === roundId);
  if (!rule) return { state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'NO_ADOPTED_OPENING_SCORE_RULE', roundId };
  const { method, ruleRef } = rule;
  const ids = new Set(selected);
  if (openingScores.length !== ids.size || !openingScores.every(({ entryId }) => ids.delete(entryId)))
    return { state: 'FILED_OPENING_SCORES_DIFFER', reason: 'OPENING_SCORE_ENTRIES_DIFFER', roundId, ruleRef };
  const issued = new Map(Array.from(rows, (row) => [row.entryId, row]));
  const compared = openingScores.map(({ entryId, initialScoreX10 }) => {
    const { reportedTotal, resultRevisionId } = issued.get(entryId);
    const scoreX10 = Number(reportedTotal.replace('.', ''));
    if (!/^(0|[1-9]\d*)\.\d$/.test(reportedTotal) || !Number.isSafeInteger(scoreX10))
      throw new Error('Unsupported issued qualification total');
    const expectedInitialScoreX10 = method === 'START_AT_ZERO' ? 0 : scoreX10;
    return { entryId, resultRevisionId, issuedTotalX10: scoreX10, initialScoreX10, expectedInitialScoreX10 };
  });
  return {
    state: compared.every((r) => r.initialScoreX10 === r.expectedInitialScoreX10)
      ? 'CONSISTENT_WITH_ISSUED_RANKS'
      : 'FILED_OPENING_SCORES_DIFFER',
    openingScores: { roundId, method, ruleRef, rows: compared },
  };
}
