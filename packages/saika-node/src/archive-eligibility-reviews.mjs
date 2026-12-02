// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { readArchivedIssuedDecision } from './archive-issued-decision.mjs';
import { BlobStore } from './blob-store.mjs';
import { containsScope } from './procedure-validation.mjs';
import { resolveIssuedProcedure } from './rule-manifest.mjs';
import { readCommand, validateRecord } from './wire.mjs';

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

export function readEligibilityReviews(db, identity, { decisionId, entryId }) {
  const { workspaceId, meetId } = identity;
  const { decision, decisionDigest, status, current } = readArchivedIssuedDecision(db, identity, decisionId);
  const { proposal } = decision;
  const effect = proposal.effects.find(
    (e) =>
      e.kind === 'SET_ENTRY_STATUS' &&
      e.payload.status === 'DSQ' &&
      e.payload.entryId === entryId &&
      e.target.targetId === entryId,
  );
  if (!effect) throw new Error('The issued decision contains no disqualification for this entry');
  const { policy } = resolveIssuedProcedure(db, workspaceId, meetId, decision);
  const rows = db.prepare(`
    SELECT r.case_id,r.owner,r.record,r.source_command,
      (SELECT json_extract(c.record,'$.lifecycle') FROM procedure_case_changes c
       WHERE c.workspace=r.workspace AND c.case_id=r.case_id ORDER BY revision DESC LIMIT 1) AS lifecycle
    FROM case_receipts r WHERE workspace=? AND meet_id=? AND json_extract(r.record,'$.eligibilityReview.decisionId')=?
      AND json_extract(r.record,'$.eligibilityReview.entryId')=? ORDER BY r.case_id`);
  const blobs = new BlobStore(db, { readOnly: true });
  const filings = [];
  for (const row of rows.iterate(workspaceId, meetId, decisionId, entryId)) {
    const receipt = JSON.parse(row.record);
    const { recordKind, documentDigest } = validateRecord('EligibilityReviewReference', receipt.eligibilityReview);
    filings.push({
      caseId: row.case_id,
      receiptNumber: receipt.receiptNumber,
      recordKind,
      documentDigest,
      lifecycle: row.lifecycle ?? receipt.lifecycle,
      state: filingState(blobs, workspaceId, row, receipt, decision, decisionDigest),
    });
  }
  const missingRecordKinds = recordKinds.filter(
    (kind) => !filings.some((f) => f.recordKind === kind && f.state === 'FILED'),
  );
  let state = 'REVIEW_CASES_FILED';
  if (!current || status.stayedEffectIds.includes(effect.effectId)) state = 'SOURCE_REVIEW_REQUIRED';
  else if (missingRecordKinds.length) state = 'REVIEW_FILINGS_MISSING';
  else if (filings.some((f) => f.state !== 'FILED')) state = 'REVIEW_FILINGS_DISPUTED';
  return {
    state,
    decisionId,
    decisionRevision: decision.decisionRevision,
    decisionDigest,
    entryId,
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
