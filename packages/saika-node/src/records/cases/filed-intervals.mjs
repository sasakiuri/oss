// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The rules for filed interval accounting papers (FiledIntervalAccounting) that the time relief check of a drafted
// proposal's frozen case record (checkFiledTimeRelief), the archived interval check
// (records/archive/archive-interval-accounting.mjs) and the exhibition clock
// (records/procedures/exhibition-clocks.mjs) apply.
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { ApiError, validateRecord } from '../../wire.mjs';
import { verifiedOriginals, wireDocumentBytes } from '../evidence/blob-store.mjs';

import { frozenDocuments } from './case-entries.mjs';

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

/** @param {Array<{ start: bigint, end: bigint }>} intervals */
function coveredDuration(intervals) {
  return mergeSpans(intervals.map(({ start, end }) => [start, end])).reduce(
    (sum, [start, end]) => sum + end - start,
    0n,
  );
}

export function creditBalance(elapsedOrFrozen) {
  const frozen = elapsedOrFrozen.filter(({ paper }) => paper.kind === 'DOCUMENTED_FREEZE');
  const elapsed = elapsedOrFrozen.filter(({ paper }) => paper.kind === 'ELAPSED_CREDIT');
  const documentedFreeze = coveredDuration(frozen);
  const filedElapsedCredit = elapsed.reduce((sum, { start, end }) => sum + end - start, 0n);
  const uniqueElapsedOutsideFreeze = coveredDuration(elapsedOrFrozen) - documentedFreeze;
  return {
    documentedFreezeMs: String(documentedFreeze),
    filedElapsedCreditMs: String(filedElapsedCredit),
    uniqueElapsedOutsideFreezeMs: String(uniqueElapsedOutsideFreeze),
    duplicateElapsedCreditMs: String(filedElapsedCredit - uniqueElapsedOutsideFreeze),
  };
}

export function intervalBounds(papers) {
  return papers.map((paper) => {
    const start = BigInt(paper.fromMs);
    const end = BigInt(paper.untilMs);
    if (start >= end) throw new Error('Invalid filed interval bounds');
    return { paper, start, end };
  });
}

export function separateAllowances(papers) {
  const independent = independentAllowance(papers);
  const supported = [];
  const unsupported = [];
  for (const paper of papers) {
    if (paper.kind !== 'SEPARATE_ALLOWANCE') continue;
    if (independent(paper.basisDigest, paper.intervalDigest)) supported.push(paper);
    else unsupported.push(paper);
  }
  return { supported, unsupported };
}

// Compare only the receipt and submissions included in this proposal's frozen case record.
export function checkFiledTimeRelief(db, blobs, workspace, owner, current, cut, effect, selectedPapers) {
  const { basisMode, compensationMs, additionalAllowanceMs, attemptIds, intervalRefs } = effect.payload;
  const requested = BigInt(compensationMs);
  const allowance = BigInt(additionalAllowanceMs);
  if (requested > 0n && basisMode === 'FROZEN_ALREADY') throw new ApiError(409, 'FROZEN_INTERVAL_ALREADY_PRESERVED');
  if (!intervalRefs.length || (!requested && !allowance)) return false;
  if (basisMode === 'COMPENSATE_ELAPSED' && allowance) return false;
  if (basisMode === 'ADDITIONAL_ONLY' && requested) return false;

  // The proposal's own cut, already checked by its caller.
  const documents = frozenDocuments(db, workspace, current, cut);
  const type = 'application/vnd.saika.filed-interval-accounting+json';
  const verified = verifiedOriginals(db);
  const selectedIntervals = new Set(intervalRefs);
  const selectedAttempts = new Set(attemptIds);
  const byAttempt = new Map();
  for (const digest of documents) {
    if (!verified(workspace, owner, digest, type)) continue;
    const bytes = wireDocumentBytes(blobs.content(workspace, owner, digest, current.scope, type));
    if (!bytes) throw new ApiError(409, 'INTERVAL_PAPER_REVIEW_REQUIRED');
    const paper = validateRecord('FiledIntervalAccounting', parseWireJson(bytes));
    if (!selectedAttempts.has(paper.attemptId) || !selectedIntervals.has(paper.intervalId)) continue;
    if (
      BigInt(paper.fromMs) >= BigInt(paper.untilMs) ||
      !documents.has(paper.intervalDigest) ||
      !documents.has(paper.basisDigest)
    )
      throw new ApiError(409, 'INTERVAL_PAPER_REVIEW_REQUIRED');
    if (!byAttempt.has(paper.attemptId)) byAttempt.set(paper.attemptId, new Map());
    const intervals = byAttempt.get(paper.attemptId);
    if (!intervals.has(paper.intervalId)) intervals.set(paper.intervalId, []);
    intervals.get(paper.intervalId).push({ ...paper, documentDigest: digest });
  }
  let documented = byAttempt.size === selectedAttempts.size;
  for (const intervals of byAttempt.values()) {
    if (intervals.size !== selectedIntervals.size) {
      documented = false;
      continue;
    }
    let filed = 0n;
    let unique = 0n;
    let separate = 0n;
    for (const papers of intervals.values()) {
      if (new Set(papers.map((paper) => paper.intervalDigest)).size !== 1)
        throw new ApiError(409, 'INTERVAL_PAPER_REVIEW_REQUIRED');
      const balance = creditBalance(intervalBounds(papers.filter((paper) => paper.kind !== 'SEPARATE_ALLOWANCE')));
      separate += coveredDuration(intervalBounds(separateAllowances(papers).supported));
      filed += BigInt(balance.filedElapsedCreditMs);
      unique += BigInt(balance.uniqueElapsedOutsideFreezeMs);
    }
    if (requested <= filed && requested > unique) throw new ApiError(409, 'DUPLICATE_FILED_TIME_CREDIT');
    if (requested > unique || allowance > separate) documented = false;
  }
  if (documented && selectedPapers) {
    for (const intervals of byAttempt.values()) for (const papers of intervals.values()) selectedPapers.push(...papers);
  }
  return documented;
}
