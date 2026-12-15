// SPDX-License-Identifier: MIT
// @ts-check
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readArchivedIssuedDecision } from './archive-issued-decision.mjs';
import { BlobStore } from './blob-store.mjs';
import { citedAtFreeze } from './case-entries.mjs';
import { validateRecord } from './wire.mjs';

export function readRulingPapers(db, identity, decisionId, mediaType, recordType) {
  const { workspaceId, meetId } = identity;
  const { decision, current } = readArchivedIssuedDecision(db, identity, decisionId);
  const { proposal } = decision;
  const row = db
    .prepare('SELECT owner,record FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?')
    .get(workspaceId, meetId, proposal.caseId);
  if (!row) throw new Error('Historical case receipt unavailable');
  const original = JSON.parse(row.record);
  const blobs = new BlobStore(db, { readOnly: true });
  function requireSource(digest, type) {
    if (!citedAtFreeze(db, workspaceId, original, proposal, digest))
      throw new Error('Document absent from frozen case evidence');
    return blobs.content(workspaceId, row.owner, digest, proposal.scope, type);
  }
  const typed = db.prepare(
    "SELECT 1 FROM blob_uploads WHERE workspace=? AND owner=? AND expected_digest=? AND media_type=? AND state='VERIFIED' LIMIT 1",
  );
  const refs = new Set(
    proposal.effects
      .filter((effect) => effect.kind === 'MANUAL_OUTCOME_ONLY')
      .flatMap((effect) => effect.payload.evidenceRefs)
      .filter((ref) => ref.kind === 'DOCUMENT')
      .map((ref) => ref.digest),
  );
  const papers = [];
  for (const digest of refs) {
    if (!typed.get(workspaceId, row.owner, digest, mediaType)) continue;
    const file = requireSource(digest, mediaType);
    if (file.size > 256 * 1024) throw new Error('Filed paper exceeds the wire record size limit');
    const paper = validateRecord(recordType, parseWireJson(Buffer.concat([...file.chunks])));
    papers.push({ ...paper, documentDigest: digest });
  }
  return { decision, current, requireSource, papers };
}
