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
