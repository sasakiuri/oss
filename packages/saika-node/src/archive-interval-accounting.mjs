// SPDX-License-Identifier: MIT
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readRulingPapers } from './archive-ruling-papers.mjs';
import { ApiError, validateRecord } from './wire.mjs';

function coveredDuration(intervals) {
  let covered = 0n;
  let coveredUntil = null;
  for (const { start, end } of intervals.toSorted((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))) {
    if (coveredUntil !== null && end <= coveredUntil) continue;
    covered += end - (coveredUntil !== null && coveredUntil > start ? coveredUntil : start);
    coveredUntil = end;
  }
  return covered;
}

function creditBalance(elapsedOrFrozen) {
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

function intervalBounds(papers) {
  return papers.map((paper) => {
    const start = BigInt(paper.fromMs);
    const end = BigInt(paper.untilMs);
    if (start >= end) throw new Error('Invalid filed interval bounds');
    return { paper, start, end };
  });
}

function separateAllowances(papers) {
  const elapsedGrounds = new Set(
    papers.filter((paper) => paper.kind !== 'SEPARATE_ALLOWANCE').map((p) => p.basisDigest),
  );
  const supported = [];
  const unsupported = [];
  for (const paper of papers) {
    if (paper.kind !== 'SEPARATE_ALLOWANCE') continue;
    if (paper.basisDigest === paper.intervalDigest || elapsedGrounds.has(paper.basisDigest)) unsupported.push(paper);
    else supported.push(paper);
  }
  return { supported, unsupported };
}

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

// Compare only the receipt and submissions included in this proposal's frozen case record.
export function checkFiledTimeRelief(db, blobs, workspace, owner, current, cut, effect, selectedPapers) {
  const { basisMode, compensationMs, additionalAllowanceMs, attemptIds, intervalRefs } = effect.payload;
  const requested = BigInt(compensationMs);
  const allowance = BigInt(additionalAllowanceMs);
  if (requested > 0n && basisMode === 'FROZEN_ALREADY') throw new ApiError(409, 'FROZEN_INTERVAL_ALREADY_PRESERVED');
  if (!intervalRefs.length || (!requested && !allowance)) return false;
  if (basisMode === 'COMPENSATE_ELAPSED' && allowance) return false;
  if (basisMode === 'ADDITIONAL_ONLY' && requested) return false;

  const documents = new Set();
  function collect(refs) {
    for (const ref of refs) if (ref.kind === 'DOCUMENT') documents.add(ref.digest);
  }
  collect(current.evidenceRefs);
  const entries = db.prepare(
    "SELECT record_bytes FROM case_entries WHERE workspace=? AND case_id=? AND operation='RecordPartySubmission' AND entry_id IN (SELECT value FROM json_each(?))",
  );
  for (const row of entries.iterate(workspace, current.caseId, JSON.stringify(cut.partySubmissionIds))) {
    const submission = parseWireJson(row.record_bytes);
    if (submission.submissionKind === 'EVIDENCE') collect(submission.evidenceRefs);
  }
  const type = 'application/vnd.saika.filed-interval-accounting+json';
  const typed = db.prepare(
    "SELECT 1 FROM blob_uploads WHERE workspace=? AND owner=? AND expected_digest=? AND media_type=? AND state='VERIFIED' LIMIT 1",
  );
  const selectedIntervals = new Set(intervalRefs);
  const selectedAttempts = new Set(attemptIds);
  const byAttempt = new Map();
  for (const digest of documents) {
    if (!typed.get(workspace, owner, digest, type)) continue;
    const file = blobs.content(workspace, owner, digest, current.scope, type);
    if (file.size > 256 * 1024) throw new ApiError(409, 'INTERVAL_PAPER_REVIEW_REQUIRED');
    const paper = validateRecord('FiledIntervalAccounting', parseWireJson(Buffer.concat([...file.chunks])));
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
