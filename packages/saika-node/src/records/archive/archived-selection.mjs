// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Pure selection reviews of issued ranks, used on archive snapshots and in live selection commands.

/**
 * @typedef {object} SelectionReview A filed selection reviewed against the issued ranks.
 * @property {string} state
 * @property {string} [reason] Why the selection requires an official review.
 * @property {number} places
 * @property {number} ranked
 * @property {number} submitted
 * @property {{ entryId: string, resultRevisionId: string | null }[]} filedResultRevisions
 */

/** @returns {SelectionReview} */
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

/**
 * Prepare the records office's draft from issued ranks. Equal ranks keep their order in the sealed document.
 * @typedef {import('@sasakiuri/saika-protocol/v3').ArchivedSelectionTerms} Terms
 * @typedef {import('@sasakiuri/saika-protocol/v3').FiledSelectionList} FiledList
 * @typedef {{state:'OFFICIAL_REVIEW_REQUIRED',reason:string,roundId?:string}} RankReview
 * @typedef {{state:'DRAFT',entryIds:FiledList['entryIds'],nextRound:FiledList['nextRound'],
 *   sourceRevisions:string[],openingRule:Terms['openingScoreRules'][number]}} RankedDraft
 */
/**
 * @param {Iterable<{entryId:string, rank:number|null, reportedTotal:string, resultRevisionId:string}>} rows
 * @param {Terms} terms
 * @param {string} roundId
 * @returns {RankedDraft | RankReview}
 */
export function draftRankedSelection(rows, terms, roundId) {
  const rule = terms.openingScoreRules?.find((entry) => entry.roundId === roundId);
  if (!rule) return { state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'NO_ADOPTED_OPENING_SCORE_RULE', roundId };
  const issued = Array.from(rows);
  const selected = issued
    .filter((row) => row.rank !== null && row.rank <= terms.places)
    .sort((a, b) => a.rank - b.rank);
  const entryIds = selected.map((row) => row.entryId);
  const review = reviewFiledSelection(issued, terms.places, entryIds);
  if (review.state !== 'CONSISTENT_WITH_ISSUED_RANKS')
    return { state: 'OFFICIAL_REVIEW_REQUIRED', reason: review.reason ?? 'ISSUED_RANKS_DO_NOT_FILL_PLACES' };
  return {
    state: 'DRAFT',
    entryIds,
    sourceRevisions: selected.map((row) => row.resultRevisionId),
    nextRound: {
      roundId,
      openingScores: selected.map((row) => ({
        entryId: row.entryId,
        initialScoreX10: rule.method === 'START_AT_ZERO' ? 0 : issuedTotalX10(row.reportedTotal),
      })),
    },
    openingRule: rule,
  };
}

function issuedTotalX10(reportedTotal) {
  const scoreX10 = Number(reportedTotal.replace('.', ''));
  if (!/^(0|[1-9]\d*)\.\d$/.test(reportedTotal) || !Number.isSafeInteger(scoreX10))
    throw new Error('Unsupported issued qualification total');
  return scoreX10;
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
    const scoreX10 = issuedTotalX10(reportedTotal);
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
