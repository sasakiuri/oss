// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on a verified archive snapshot (archive.mjs eligibility-reviews).
import { isDeepStrictEqual } from 'node:util';

import { containsScope } from '../../procedure-validation.mjs';
import { resolveIssuedProcedure } from '../../rule-manifest.mjs';
import { readCommand, validateRecord } from '../../wire.mjs';
import { readEntryCategoryCorrection } from '../cases/entry-category-correction.mjs';
import { BlobStore } from '../evidence/blob-store.mjs';

import { readArchivedIssuedDecision } from './archive-issued-decision.mjs';

/**
 * The effect kind that carries the office changes. Another effect read as one carries none.
 * @typedef {Extract<import('@sasakiuri/saika-protocol/v3').DecisionEffect,
 *   { kind: 'MANUAL_OUTCOME_ONLY' }>} ManualOutcome
 */

const recordKinds = ['INDIVIDUAL_STANDINGS', 'TEAM_STANDINGS', 'SELECTION_LIST'];

function filingState(blobs, workspace, row, receipt, decision, decisionDigest) {
  const ref = receipt.eligibilityReview;
  const command = row.source_command && readCommand(row.source_command);
  if (
    command?.operation !== 'RecordCaseReceipt' ||
    command.workspaceId !== workspace ||
    command.targetId !== receipt.caseId ||
    command.payload.caseId !== receipt.caseId ||
    !isDeepStrictEqual(command.payload.eligibilityReview, ref) ||
    !isDeepStrictEqual(command.payload.evidenceRefs, receipt.evidenceRefs) ||
    !isDeepStrictEqual(command.payload.scope, receipt.scope)
  )
    throw new Error('Eligibility review differs from its filed receipt');
  if (
    ref.decisionRevision !== decision.decisionRevision ||
    ref.decisionDigest !== decisionDigest ||
    !containsScope(decision.proposal.scope, receipt.scope)
  )
    return 'SOURCE_MISMATCH';
  if (!receipt.evidenceRefs.some((e) => e.kind === 'DOCUMENT' && e.digest === ref.documentDigest))
    return 'DOCUMENT_UNVERIFIED';
  try {
    // The archive inspection has already rehashed verified uploads. Check this clerk's access and the receipt scope.
    blobs.content(workspace, row.owner, ref.documentDigest, receipt.scope);
  } catch (e) {
    if (e.status === 404 && e.code === 'NOT_FOUND') return 'DOCUMENT_UNVERIFIED';
    throw e;
  }
  return 'FILED';
}

function readPaperReview(db, identity, caseId, documentDigest) {
  const row = db
    .prepare(
      `SELECT d.id,json_extract(d.record,'$.recordOrigin') AS origin FROM procedure_records d
    WHERE d.workspace=? AND d.case_id=? AND d.kind='decisions' AND d.id=(
      SELECT json_extract(c.record,'$.decisionHeadId') FROM procedure_case_changes c WHERE c.workspace=d.workspace AND c.case_id=d.case_id ORDER BY revision DESC LIMIT 1
    ) ORDER BY d.version DESC LIMIT 1`,
    )
    .get(identity.workspaceId, caseId);
  if (!row?.id) return null;
  if (row.origin !== 'NATIVE_ISSUANCE') return { state: 'PAPER_REVIEW_REQUIRED', decisionId: row.id };
  const { decision, decisionDigest, current, status } = readArchivedIssuedDecision(db, identity, row.id);
  const { proposal } = decision;
  const [effect] = proposal.effects;
  const { policy } = resolveIssuedProcedure(db, identity.workspaceId, identity.meetId, decision);
  if (
    proposal.caseId !== caseId ||
    policy.decisionKind !== 'ELIGIBILITY' ||
    proposal.effects.length !== 1 ||
    effect.kind !== 'MANUAL_OUTCOME_ONLY' ||
    effect.target.targetKind !== 'PROCEDURE' ||
    effect.target.targetId !== caseId ||
    !effect.payload.evidenceRefs.some((ref) => ref.kind === 'DOCUMENT' && ref.digest === documentDigest)
  )
    return { state: 'PAPER_REVIEW_REQUIRED', decisionId: row.id };
  return {
    state:
      current &&
      status.effectStatus === 'APPLIED' &&
      status.noticeState === 'RECIPIENTS_CONFIRMED' &&
      !status.stayedEffectIds.length
        ? 'CONFIRMED'
        : 'PAPER_REVIEW_REQUIRED',
    decisionId: row.id,
    decisionDigest,
    authority: decision.authority,
    evidenceCutDigest: proposal.evidenceCutDigest,
    ruleRefs: proposal.ruleRefs,
    findings: proposal.findings,
    reasoning: proposal.reasoning,
    disposition: effect.payload.description,
    evidenceRefs: effect.payload.evidenceRefs,
  };
}

export function readEligibilityReviews(db, identity, { decisionId, entryId }) {
  const { workspaceId, meetId } = identity;
  const { decision, decisionDigest, status, current } = readArchivedIssuedDecision(db, identity, decisionId);
  const { proposal } = decision;
  const effect = proposal.effects.find(
    (e) =>
      (e.kind === 'MANUAL_OUTCOME_ONLY' && e.payload.entryCategoryCorrection?.entryId === entryId) ||
      (e.kind === 'SET_ENTRY_STATUS' &&
        e.payload.status === 'DSQ' &&
        e.payload.entryId === entryId &&
        e.target.targetId === entryId),
  );
  if (!effect)
    throw new Error('The issued decision contains no disqualification or entry category correction for this entry');
  const { policy } = resolveIssuedProcedure(db, workspaceId, meetId, decision);
  const rows = db.prepare(`
    SELECT r.case_id,r.owner,r.record,r.source_command,
      (SELECT json_extract(c.record,'$.lifecycle') FROM procedure_case_changes c
       WHERE c.workspace=r.workspace AND c.case_id=r.case_id ORDER BY revision DESC LIMIT 1) AS lifecycle
    FROM case_receipts r WHERE workspace=? AND meet_id=? AND json_extract(r.record,'$.eligibilityReview.decisionId')=?
      AND json_extract(r.record,'$.eligibilityReview.entryId')=? ORDER BY r.case_id`);
  const blobs = new BlobStore(db, { readOnly: true });
  const correction =
    /** @type {ManualOutcome} */ (effect).payload.entryCategoryCorrection &&
    readEntryCategoryCorrection(db, blobs, workspaceId, proposal, policy, []);
  const filings = [];
  for (const row of rows.iterate(workspaceId, meetId, decisionId, entryId)) {
    const receipt = JSON.parse(row.record);
    const { recordKind, documentDigest } = validateRecord('EligibilityReviewReference', receipt.eligibilityReview);
    const state = filingState(blobs, workspaceId, row, receipt, decision, decisionDigest);
    filings.push({
      caseId: row.case_id,
      receiptNumber: receipt.receiptNumber,
      recordKind,
      documentDigest,
      lifecycle: row.lifecycle ?? receipt.lifecycle,
      state,
      ...(correction && {
        reviewDecision: state === 'FILED' ? readPaperReview(db, identity, row.case_id, documentDigest) : null,
      }),
    });
  }
  const missingRecordKinds = recordKinds.filter(
    (kind) => !filings.some((f) => f.recordKind === kind && f.state === 'FILED'),
  );
  let state = 'REVIEW_CASES_FILED';
  if (!current || status.stayedEffectIds.includes(effect.effectId)) state = 'SOURCE_REVIEW_REQUIRED';
  else if (correction && (status.effectStatus !== 'APPLIED' || status.noticeState !== 'RECIPIENTS_CONFIRMED'))
    state = 'SOURCE_APPLICATION_PENDING';
  else if (missingRecordKinds.length) state = 'REVIEW_FILINGS_MISSING';
  else if (filings.some((f) => f.state !== 'FILED')) state = 'REVIEW_FILINGS_DISPUTED';
  else if (correction)
    state = filings.every((f) => f.reviewDecision?.state === 'CONFIRMED')
      ? 'PAPER_REVIEWS_CONFIRMED'
      : 'PAPER_REVIEW_DECISIONS_PENDING';
  return {
    state,
    decisionId,
    decisionRevision: decision.decisionRevision,
    decisionDigest,
    entryId,
    ...(correction && { registrationCorrection: correction }),
    effectId: effect.effectId,
    effectStatus: status.effectStatus,
    reviewStatus: status.reviewStatus,
    scope: proposal.scope,
    sourceCaseId: proposal.caseId,
    evidenceCutDigest: proposal.evidenceCutDigest,
    ruleRefs: proposal.ruleRefs,
    authority: { ...decision.authority, roles: policy.authorityRoles, ruleManifestDigest: proposal.ruleManifestDigest },
    missingRecordKinds,
    filings,
  };
}
