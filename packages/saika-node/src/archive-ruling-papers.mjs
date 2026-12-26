// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readArchivedIssuedDecision } from './records/archive/archive-issued-decision.mjs';
import { citedAtFreeze } from './records/cases/case-entries.mjs';
import { filedReceipt } from './records/cases/case-receipts.mjs';
import { BlobStore, verifiedOriginals, wireDocumentBytes } from './records/evidence/blob-store.mjs';
import { validateRecord } from './wire.mjs';

export function readRulingPapers(db, identity, decisionId, mediaType, recordType) {
  const { workspaceId, meetId } = identity;
  const { decision, current } = readArchivedIssuedDecision(db, identity, decisionId);
  const { proposal } = decision;
  const row = filedReceipt(db, workspaceId, proposal.caseId, { meetId });
  if (!row) throw new Error('Historical case receipt unavailable');
  const original = JSON.parse(row.record);
  const blobs = new BlobStore(db, { readOnly: true });
  function requireSource(digest, type) {
    if (!citedAtFreeze(db, workspaceId, original, proposal, digest))
      throw new Error('Document absent from frozen case evidence');
    return blobs.content(workspaceId, row.owner, digest, proposal.scope, type);
  }
  const verified = verifiedOriginals(db);
  const refs = new Set(
    proposal.effects
      .filter((effect) => effect.kind === 'MANUAL_OUTCOME_ONLY')
      .flatMap((effect) => effect.payload.evidenceRefs)
      .filter((ref) => ref.kind === 'DOCUMENT')
      .map((ref) => ref.digest),
  );
  const papers = [];
  for (const digest of refs) {
    if (!verified(workspaceId, row.owner, digest, mediaType)) continue;
    const bytes = wireDocumentBytes(requireSource(digest, mediaType));
    if (!bytes) throw new Error('Filed paper exceeds the wire record size limit');
    const paper = validateRecord(recordType, parseWireJson(bytes));
    papers.push({ ...paper, documentDigest: digest });
  }
  return { decision, current, requireSource, papers };
}
