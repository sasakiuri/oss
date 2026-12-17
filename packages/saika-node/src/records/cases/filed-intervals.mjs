// SPDX-License-Identifier: MIT
// @ts-check
// The rules for filed interval accounting papers (FiledIntervalAccounting) that both the issued time relief check
// (records/archive/archive-interval-accounting.mjs) and the exhibition clock
// (records/procedures/exhibition-clocks.mjs) apply.

/**
 * Merges spans [start, end) into sorted, disjoint spans; touching spans merge. The spans hold either numbers or
 * bigints.
 * @template {number | bigint} T
 * @param {Array<[T, T]>} spans
 * @returns {Array<[T, T]>}
 */
export function mergeSpans(spans) {
  /** @type {Array<[T, T]>} */
  const merged = [];
  for (const [start, end] of spans.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const previous = merged.at(-1);
    if (!previous || previous[1] < start) merged.push([start, end]);
    else if (end > previous[1]) previous[1] = end;
  }
  return merged;
}

/**
 * Whether a separate allowance counts: its grounds are neither the interval original nor the grounds of an elapsed
 * credit or freeze filed for the same interval. Returns the check for one interval's papers.
 * @param {Array<{ kind: string, basisDigest: string }>} papers
 * @returns {(basisDigest: string, intervalDigest: string) => boolean}
 */
export function independentAllowance(papers) {
  const grounds = new Set(papers.filter((paper) => paper.kind !== 'SEPARATE_ALLOWANCE').map((p) => p.basisDigest));
  return (basisDigest, intervalDigest) => basisDigest !== intervalDigest && !grounds.has(basisDigest);
}
