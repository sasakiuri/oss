// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The filed papers of a selection withdrawal, checked against the issued standings they withdraw an entry from:
// when the withdrawal is drafted, issued and applied on the live ledger, and on a verified archive snapshot
// (archive.mjs selection-withdrawal) together with the register of earlier withdrawals.
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { containsScope, soleCaseOutcome } from '../../procedure-validation.mjs';
import { resolveIssuedProcedure } from '../../rule-manifest.mjs';
import { ApiError, RecordIntegrityError, validateRecord } from '../../wire.mjs';
import { citedAtFreeze } from '../cases/case-entries.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';
import { isApplied, isServed, isUnstayed, procedureRecord } from '../cases/procedure-records.mjs';
import { fixedFilingTime, utcInstantKey } from '../cases/utc-instant.mjs';
import { BlobStore, wireDocumentBytes } from '../evidence/blob-store.mjs';
import { readNativePublicationHead } from '../results/native-publication-reader.mjs';

import { readArchivedIssuedDecision } from './archive-issued-decision.mjs';
import { readWithdrawalStandings } from './archive-publication.mjs';
import { reviewFiledReplacement } from './archived-selection.mjs';

/**
 * The effect kind that carries the office changes. Another effect read as one carries none.
 * @typedef {Extract<import('@sasakiuri/saika-protocol/v3').DecisionEffect,
 *   { kind: 'MANUAL_OUTCOME_ONLY' }>} ManualOutcome
 */

function requirePaper(ok, code = 'SELECTION_WITHDRAWAL_SOURCE_MISMATCH') {
  if (!ok) throw new ApiError(409, code);
}

function previousRulings(db, workspace, meet, scope, round, publication, asIssued) {
  const records = db.prepare(`SELECT record FROM procedure_records WHERE workspace=? AND kind='selection-withdrawals'
    AND json_extract(record,'$.meetId')=? AND json_extract(record,'$.scopeId')=? AND json_extract(record,'$.roundId')=? AND json_extract(record,'$.publicationId')=? ORDER BY rowid`);
  const withdrawals = [];
  let previous = null,
    previousUnderReview = false;
  for (const row of records.iterate(workspace, meet, scope, round, publication)) {
    const step = JSON.parse(row.record);
    if (step.decisionId === asIssued) break;
    const { current, status } = readArchivedIssuedDecision(
      db,
      { workspaceId: workspace, meetId: meet },
      step.decisionId,
    );
    if (!current || !isApplied(status) || !isServed(status) || !isUnstayed(status)) previousUnderReview = true;
    requirePaper(
      !previous || previous.revisedListDigest === step.originalListDigest,
      'SELECTION_WITHDRAWAL_PRIOR_REVIEW_REQUIRED',
    );
    withdrawals.push(step.entryId);
    previous = step;
  }
  requirePaper(asIssued || !previousUnderReview, 'SELECTION_WITHDRAWAL_PRIOR_REVIEW_REQUIRED');
  return { withdrawals, previous, previousUnderReview };
}

/**
 * Checks the papers of a selection withdrawal on the proposal's single manual outcome and returns the register entry.
 * `excluded` names the papers that may not accompany it on the effect (drafting and issuance); an issued decision's
 * papers are read with none. `asIssued` is the decision ID when the papers are read again for an issued decision.
 */
export function checkSelectionWithdrawal(
  db,
  blobs,
  workspace,
  proposal,
  policy,
  bundle,
  now,
  excluded,
  asIssued,
  publication,
) {
  const rule = policy.selectionWithdrawalRule;
  const [effect] = proposal.effects;
  const change = effect.payload.selectionWithdrawal;
  requirePaper(
    rule &&
      change &&
      soleCaseOutcome(proposal, proposal.caseId) &&
      !excluded.some((key) => effect.payload[key]) &&
      proposal.ruleRefs.some((r) => isDeepStrictEqual(r, rule.ruleRef)),
    'SELECTION_WITHDRAWAL_RULE_REQUIRED',
  );
  const row = filedReceipt(db, workspace, proposal.caseId);
  const receipt = row && JSON.parse(row.record);
  requirePaper(receipt?.caseKind === 'ELIGIBILITY');
  function read(kind, hash) {
    requirePaper(
      effect.payload.evidenceRefs.some((ref) => ref.kind === 'DOCUMENT' && ref.digest === hash) &&
        citedAtFreeze(db, workspace, receipt, proposal, hash),
    );
    const bytes = wireDocumentBytes(blobs.content(workspace, row.owner, hash, receipt.scope));
    requirePaper(bytes, 'SELECTION_WITHDRAWAL_PAPER_REQUIRES_MANUAL_REVIEW');
    return validateRecord(kind, parseWireJson(bytes));
  }
  const original = read('FiledSelectionList', change.originalListDigest),
    revised = read('FiledSelectionList', change.revisedListDigest);
  const withdrawal = read('FiledSelectionWithdrawal', change.withdrawalDigest),
    phase = read('FiledSelectionRoundStatus', change.roundStatusDigest);
  const { scopeId, roundId } = rule;
  requirePaper(
    containsScope(proposal.scope, {
      meetId: proposal.scope.meetId,
      coverage: 'ROUNDS',
      eventIds: [rule.eventId],
      roundIds: [roundId],
      cellIds: [],
      attemptIds: [],
    }),
  );
  requirePaper(
    original.scopeId === scopeId &&
      revised.scopeId === scopeId &&
      original.selectionRoundId === roundId &&
      revised.selectionRoundId === roundId &&
      (!original.nextRound || original.nextRound.roundId === roundId) &&
      (!revised.nextRound || revised.nextRound.roundId === roundId) &&
      revised.publicationId === original.publicationId &&
      revised.documentDigest === original.documentDigest &&
      withdrawal.scopeId === scopeId &&
      withdrawal.roundId === roundId &&
      withdrawal.entryId === change.entryId &&
      withdrawal.publicationId === original.publicationId &&
      receipt.reportedByRef === withdrawal.signedByRef,
  );
  requirePaper(
    phase.scopeId === scopeId &&
      phase.roundId === roundId &&
      phase.withdrawalDigest === change.withdrawalDigest &&
      phase.reportedByRef !== withdrawal.signedByRef &&
      phase.state === 'NOT_STARTED' &&
      utcInstantKey(withdrawal.signedAt) <= utcInstantKey(receipt.enteredAt) &&
      utcInstantKey(phase.observedAt) >= utcInstantKey(withdrawal.signedAt) &&
      utcInstantKey(phase.observedAt) <= utcInstantKey(now),
    'SELECTION_WITHDRAWAL_ROUND_REVIEW_REQUIRED',
  );
  requirePaper(
    original.nextRound?.runId === phase.runId && revised.nextRound?.runId === phase.runId,
    'SELECTION_WITHDRAWAL_RUN_MISMATCH',
  );
  const meetId = proposal.scope.meetId;
  const history = previousRulings(db, workspace, meetId, scopeId, roundId, original.publicationId, asIssued);
  let standings;
  try {
    standings = readWithdrawalStandings(
      db,
      { workspaceId: workspace, meetId },
      original,
      change.originalListDigest,
      proposal.ruleManifestDigest,
      revised,
      !asIssued,
      publication,
    );
  } catch (error) {
    if (error instanceof RecordIntegrityError)
      throw new ApiError(409, 'SELECTION_WITHDRAWAL_STANDINGS_REVIEW_REQUIRED', error.message);
    throw error;
  }
  const { assessment, rows } = standings;
  requirePaper(
    history.previous
      ? history.previous.revisedListDigest === change.originalListDigest
      : assessment.state === 'CONSISTENT_WITH_ISSUED_RANKS',
    'SELECTION_WITHDRAWAL_LIST_REVIEW_REQUIRED',
  );
  const deadline = bundle.deadlinePolicies.find((p) => p.policyId === rule.deadlinePolicyId);
  const filingTime = fixedFilingTime(receipt.enteredAt, deadline);
  const outcome = reviewFiledReplacement(
    rows.values(),
    original.entryIds,
    revised.entryIds,
    change.entryId,
    rule.replacement,
    filingTime,
    history.withdrawals,
  );
  requirePaper(!outcome.reason, outcome.reason);
  return {
    previousUnderReview: history.previousUnderReview,
    papers: { withdrawal, originalEntries: original.entryIds, revisedEntries: revised.entryIds },
    revisedList: revised,
    record: {
      ...change,
      eventId: rule.eventId,
      scopeId,
      roundId,
      meetId,
      publicationId: original.publicationId,
      issuedDocumentDigest: original.documentDigest,
      sourceCutDigest: assessment.sourceCutDigest,
      previousDecisionId: history.previous?.decisionId ?? null,
      receiptNumber: receipt.receiptNumber,
      enteredAt: receipt.enteredAt,
      deadline,
      filingTime,
      ruleRef: rule.ruleRef,
      replacement: rule.replacement,
      roundStatus: phase,
      outcome,
    },
  };
}

export function latestRoundWithdrawal(db, identity, scopeId, roundId, publication) {
  const row = db
    .prepare(
      `SELECT id FROM procedure_records WHERE workspace=? AND kind='selection-withdrawals'
    AND json_extract(record,'$.meetId')=? AND json_extract(record,'$.scopeId')=?
    AND (? IS NULL OR json_extract(record,'$.roundId')=?) ORDER BY rowid DESC LIMIT 1`,
    )
    .get(identity.workspaceId, identity.meetId, scopeId, roundId ?? null, roundId ?? null);
  return row && readWithdrawal(db, identity, row.id, publication);
}

export function readArchivedSelectionWithdrawal(db, identity, decisionId) {
  return readWithdrawal(db, identity, decisionId).report;
}

function readWithdrawal(db, identity, decisionId, publication) {
  const { decision, decisionDigest, current, status } = readArchivedIssuedDecision(db, identity, decisionId);
  const { proposal } = decision;
  const row = procedureRecord(db, identity.workspaceId, 'selection-withdrawals', decisionId);
  if (
    row?.caseId !== proposal.caseId ||
    !(/** @type {ManualOutcome} */ (proposal.effects[0]).payload.selectionWithdrawal)
  )
    throw new RecordIntegrityError('No filed selection withdrawal for this decision');
  const { policy, bundle } = resolveIssuedProcedure(db, identity.workspaceId, identity.meetId, decision);
  const {
    record: check,
    revisedList,
    previousUnderReview,
    papers,
  } = checkSelectionWithdrawal(
    db,
    new BlobStore(db, { readOnly: true }),
    identity.workspaceId,
    proposal,
    policy,
    bundle,
    decision.issuedAt.recordedAt,
    [],
    decisionId,
    publication,
  );
  const stored = row.value;
  if (!isDeepStrictEqual({ ...check, decisionId, caseId: proposal.caseId }, stored))
    throw new RecordIntegrityError('Withdrawal register differs from the admitted papers');
  const source = readNativePublicationHead(db, identity.workspaceId, check.publicationId);
  const latest = db
    .prepare(
      `SELECT id FROM procedure_records WHERE workspace=? AND kind='selection-withdrawals' AND json_extract(record,'$.meetId')=? AND json_extract(record,'$.scopeId')=? AND json_extract(record,'$.roundId')=? AND json_extract(record,'$.publicationId')=? ORDER BY rowid DESC LIMIT 1`,
    )
    .get(identity.workspaceId, identity.meetId, check.scopeId, check.roundId, check.publicationId);
  let state = 'CONFIRMED';
  if (previousUnderReview || !current || !isUnstayed(status) || source?.currentStatus !== 'CURRENT')
    state = 'REVIEW_REQUIRED';
  else if (!isApplied(status) || !isServed(status)) state = 'AWAITING_CONFIRMATION';
  else if (latest?.id !== decisionId) state = 'SUPERSEDED';
  return {
    revisedList,
    report: {
      ...stored,
      papers,
      state,
      decisionDigest,
      authority: decision.authority,
      evidenceCutDigest: proposal.evidenceCutDigest,
      noticeState: status.noticeState,
      effectStatus: status.effectStatus,
    },
  };
}

export function withdrawalBasisCurrent(db, workspace, record) {
  const head = readNativePublicationHead(db, workspace, record.publicationId);
  if (head?.currentStatus !== 'CURRENT') return false;
  const history = previousRulings(
    db,
    workspace,
    record.meetId,
    record.scopeId,
    record.roundId,
    record.publicationId,
    record.decisionId,
  );
  return !history.previousUnderReview;
}
