// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The archived interval check: readArchivedIntervalAccounting runs on a verified archive snapshot (archive.mjs
// check-filed-interval).
import { readRulingPapers } from '../../archive-ruling-papers.mjs';
import { creditBalance, intervalBounds, separateAllowances } from '../cases/filed-intervals.mjs';

export function inspectIntervalAccounting(papers) {
  const intervals = intervalBounds(papers);
  const overlaps = [];
  const unsupportedAllowances = separateAllowances(papers).unsupported.map((paper) => paper.documentDigest);
  let balance = null;
  const result = (state) => ({ state, papers, overlaps, unsupportedAllowances, balance });
  if (!intervals.length) return result('NO_INTERVAL_PAPERS');
  if (new Set(papers.map((paper) => paper.intervalDigest)).size !== 1) return result('INTERVAL_ORIGINALS_DIFFER');
  const elapsedOrFrozen = intervals.filter(({ paper }) => paper.kind !== 'SEPARATE_ALLOWANCE');
  balance = creditBalance(elapsedOrFrozen);
  for (const [i, first] of elapsedOrFrozen.entries()) {
    for (const second of elapsedOrFrozen.slice(i + 1)) {
      if (first.paper.kind !== 'ELAPSED_CREDIT' && second.paper.kind !== 'ELAPSED_CREDIT') continue;
      const start = first.start > second.start ? first.start : second.start;
      const end = first.end < second.end ? first.end : second.end;
      if (start < end)
        overlaps.push({
          first: first.paper.documentDigest,
          second: second.paper.documentDigest,
          fromMs: String(start),
          untilMs: String(end),
        });
    }
  }
  if (overlaps.length) return result('OVERLAPPING_CREDIT');
  if (unsupportedAllowances.length) return result('ADDITIONAL_BASIS_REQUIRED');
  if (!elapsedOrFrozen.some(({ paper }) => paper.kind === 'ELAPSED_CREDIT'))
    return result('NO_ELAPSED_CREDIT_REPORTED');
  if (!elapsedOrFrozen.some(({ paper }) => paper.kind === 'DOCUMENTED_FREEZE')) return result('NO_FREEZE_REPORTED');
  return result('NO_OVERLAP_IN_FILED_PAPERS');
}

export function readArchivedIntervalAccounting(db, identity, { decisionId, attemptId, intervalId }) {
  const { decision, current, requireSource, papers } = readRulingPapers(
    db,
    identity,
    decisionId,
    'application/vnd.saika.filed-interval-accounting+json',
    'FiledIntervalAccounting',
  );
  if (decision.proposal.scope.coverage === 'TARGETS' && !decision.proposal.scope.attemptIds.includes(attemptId))
    throw new Error('Attempt outside the issued case scope');
  const selected = papers.filter((paper) => paper.attemptId === attemptId && paper.intervalId === intervalId);
  for (const paper of selected) {
    requireSource(paper.intervalDigest);
    requireSource(paper.basisDigest);
  }
  return {
    decisionId,
    decisionRevision: decision.decisionRevision,
    current,
    attemptId,
    intervalId,
    ...inspectIntervalAccounting(selected),
  };
}
