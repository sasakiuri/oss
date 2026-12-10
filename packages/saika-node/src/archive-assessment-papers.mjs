// SPDX-License-Identifier: MIT
import schema from '@sasakiuri/saika-protocol/v3/contracts/wire.schema.json' with { type: 'json' };
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { BlobStore } from './blob-store.mjs';
import { validateRecord } from './wire.mjs';

const mediaType = 'application/vnd.saika.assessment-paper+json';

export function summarizeAssessmentPapers(papers) {
  const categories = schema.$defs.FiledAssessmentPaper?.properties.category.enum;
  if (!categories) throw new Error('The installed office protocol does not support filed assessment papers.');
  return Object.fromEntries(
    categories.map((category) => {
      const reports = papers.filter((paper) => paper.category === category);
      const findings = new Set(reports.map((paper) => paper.finding));
      const state = findings.size > 1 ? 'DIFFERING_REPORTS' : reports.length ? 'REPORTED' : 'NO_REPORT';
      return [category, { state, reports }];
    }),
  );
}

export function readAssessmentPapers(db, { workspaceId, meetId }, { caseId, subjectDigest }) {
  const receipt = db
    .prepare('SELECT owner,record FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?')
    .get(workspaceId, meetId, caseId);
  if (!receipt) throw new Error('Assessment case receipt unavailable');
  const original = JSON.parse(receipt.record);
  if (original.caseId !== caseId || original.scope.meetId !== meetId)
    throw new Error('Assessment case identity differs');
  const blobs = new BlobStore(db, { readOnly: true });
  const typed = db.prepare(
    "SELECT 1 FROM blob_uploads WHERE workspace=? AND owner=? AND expected_digest=? AND media_type=? AND state='VERIFIED' LIMIT 1",
  );
  const papers = [];
  function collect(owner, entryId, refs) {
    const documents = new Set(refs.filter((ref) => ref.kind === 'DOCUMENT').map((ref) => ref.digest));
    for (const digest of documents) {
      if (!typed.get(workspaceId, owner, digest, mediaType)) continue;
      const file = blobs.content(workspaceId, owner, digest, original.scope, mediaType);
      if (file.size > 256 * 1024) throw new Error('Filed assessment exceeds the wire record size limit');
      const paper = validateRecord('FiledAssessmentPaper', parseWireJson(Buffer.concat([...file.chunks])));
      if (paper.subjectDigest !== subjectDigest) continue;
      if (paper.sourceDigest === digest || !documents.has(paper.sourceDigest))
        throw new Error('Assessment requires its original evidence in the same filing');
      blobs.content(workspaceId, owner, paper.sourceDigest, original.scope);
      papers.push({
        ...paper,
        receiptNumber: original.receiptNumber,
        entryId,
        filedByPrincipalId: owner,
        paperDigest: digest,
      });
    }
  }
  collect(receipt.owner, null, original.evidenceRefs);
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='case_entries'").get()) {
    const entries = db.prepare(
      "SELECT entry_id,record_bytes FROM case_entries WHERE workspace=? AND case_id=? AND operation='RecordPartySubmission' ORDER BY revision",
    );
    for (const row of entries.iterate(workspaceId, caseId)) {
      const entry = parseWireJson(row.record_bytes);
      if (entry.caseId !== caseId || entry.workspaceId !== workspaceId || row.entry_id !== entry.entryId)
        throw new Error('Assessment filing differs from the archive index');
      collect(entry.recordedByPrincipalId ?? receipt.owner, row.entry_id, entry.evidenceRefs);
    }
  }
  return { caseId, subjectDigest, categories: summarizeAssessmentPapers(papers) };
}
