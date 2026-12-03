// SPDX-License-Identifier: MIT

export function reviewFiledSelection(rows, places, selected) {
  const entries = new Map();
  let ranked = 0,
    within = 0;
  for (const row of rows) {
    const { entryId, rank } = row;
    if (entries.has(entryId)) throw new Error('Duplicate entry in issued standings');
    entries.set(entryId, row);
    if (rank !== null) {
      ranked++;
      if (rank <= places) within++;
    }
  }
  const counts = {
    places,
    ranked,
    submitted: selected.length,
    filedResultRevisions: selected.map((entryId) => ({
      entryId,
      resultRevisionId: entries.get(entryId)?.resultRevisionId ?? null,
    })),
  };
  if (ranked < places) return { ...counts, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'INSUFFICIENT_RANKED_ENTRIES' };
  if (within > places) return { ...counts, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'TIE_AT_CUTOFF' };
  const matches =
    selected.length === places &&
    selected.every((id) => {
      const rank = entries.get(id)?.rank;
      return rank != null && rank <= places;
    });
  return { ...counts, state: matches ? 'CONSISTENT_WITH_ISSUED_RANKS' : 'FILED_LIST_DIFFERS' };
}

// Both papers are supplied by the records office. Compare the submitted change with the issued ranks.
export function reviewFiledReplacement(rows, before, after, withdrawn, mode, filingTime, earlierWithdrawals = []) {
  const pending = (reason) => ({ state: 'OFFICIAL_REVIEW_REQUIRED', reason });
  if (filingTime !== 'TIMELY' && filingTime !== 'LATE') return pending('FILING_TIME_UNRESOLVED');
  const previous = new Set(before);
  const revised = new Set(after);
  if (!previous.has(withdrawn)) return pending('WITHDRAWN_ENTRY_NOT_ON_ORIGINAL');
  if (revised.has(withdrawn)) return pending('WITHDRAWN_ENTRY_RETAINED');
  if (revised.size !== after.length || before.some((id) => id !== withdrawn && !revised.has(id)))
    return pending('RETAINED_ENTRIES_DIFFER');
  const added = after.filter((id) => !previous.has(id));
  if (!added.length) return { state: 'VACANCY_VERIFIED' };
  if (added.length !== 1) return pending('RETAINED_ENTRIES_DIFFER');
  if (mode !== 'NEXT_ISSUED_RANK') return pending('SUBSTITUTION_NOT_PERMITTED');
  if (filingTime !== 'TIMELY') return pending('SUBSTITUTION_OUTSIDE_DEADLINE');
  const unavailable = new Set([...previous, ...earlierWithdrawals]);
  let best = Infinity,
    tied = false,
    submittedRank = null;
  for (const { entryId, rank } of rows) {
    if (rank === null || unavailable.has(entryId)) continue;
    if (entryId === added[0]) submittedRank = rank;
    if (rank < best) {
      best = rank;
      tied = false;
    } else if (rank === best) tied = true;
  }
  if (submittedRank !== best) return pending('SUBMITTED_RANK_DIFFERS');
  if (tied) return pending('SUBSTITUTE_RANK_TIED');
  return { state: 'SUBSTITUTE_VERIFIED', entryId: added[0], issuedRank: submittedRank };
}

// Selection has already been checked against the sealed qualification table.
export function reviewFiledOpeningScores(
  rows,
  selected,
  { roundId, openingScores },
  rules = [],
  filedRoundId = roundId,
) {
  if (filedRoundId !== roundId)
    return {
      state: 'OFFICIAL_REVIEW_REQUIRED',
      reason: 'FILED_DESTINATION_ROUNDS_DIFFER',
      filedRoundId,
      openingRoundId: roundId,
    };
  const rule = rules.find((item) => item.roundId === roundId);
  if (!rule) return { state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'NO_ADOPTED_OPENING_SCORE_RULE', roundId };
  const { method, ruleRef } = rule;
  const ids = new Set(selected);
  if (openingScores.length !== ids.size || !openingScores.every(({ entryId }) => ids.delete(entryId)))
    return { state: 'FILED_OPENING_SCORES_DIFFER', reason: 'OPENING_SCORE_ENTRIES_DIFFER', roundId, ruleRef };
  const issued = new Map(Array.from(rows, (row) => [row.entryId, row]));
  if (!selected.every((id) => issued.has(id)))
    return { state: 'FILED_OPENING_SCORES_DIFFER', reason: 'OPENING_SCORE_ENTRY_NOT_ISSUED', roundId, ruleRef };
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
