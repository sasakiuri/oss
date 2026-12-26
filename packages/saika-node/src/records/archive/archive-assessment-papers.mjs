// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on a verified archive snapshot (archive.mjs assessment-papers).
import schema from '@sasakiuri/saika-protocol/v3/contracts/wire.schema.json' with { type: 'json' };
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { validateRecord } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';
import { BlobStore, verifiedOriginals, wireDocumentBytes } from '../evidence/blob-store.mjs';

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
  const receipt = filedReceipt(db, workspaceId, caseId, { meetId });
  if (!receipt) throw new Error('Assessment case receipt unavailable');
  const original = JSON.parse(receipt.record);
  if (original.caseId !== caseId || original.scope.meetId !== meetId)
    throw new Error('Assessment case identity differs');
  const blobs = new BlobStore(db, { readOnly: true });
  const verified = verifiedOriginals(db);
  const papers = [];
  function collect(owner, entryId, refs) {
    const documents = new Set(refs.filter((ref) => ref.kind === 'DOCUMENT').map((ref) => ref.digest));
    for (const digest of documents) {
      if (!verified(workspaceId, owner, digest, mediaType)) continue;
      const bytes = wireDocumentBytes(blobs.content(workspaceId, owner, digest, original.scope, mediaType));
      if (!bytes) throw new Error('Filed assessment exceeds the wire record size limit');
      const paper = validateRecord('FiledAssessmentPaper', parseWireJson(bytes));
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
  if (hasTable(db, 'case_entries')) {
    const entries = db.prepare(
      "SELECT entry_id,record_bytes FROM case_entries WHERE workspace=? AND case_id=? AND operation='RecordPartySubmission' ORDER BY revision",
    );
    for (const row of entries.iterate(workspaceId, caseId)) {
      /** @type {any} The filing is checked against the archive index below. */
      const entry = parseWireJson(row.record_bytes);
      if (entry.caseId !== caseId || entry.workspaceId !== workspaceId || row.entry_id !== entry.entryId)
        throw new Error('Assessment filing differs from the archive index');
      collect(entry.recordedByPrincipalId ?? receipt.owner, row.entry_id, entry.evidenceRefs);
    }
  }
  return { caseId, subjectDigest, categories: summarizeAssessmentPapers(papers) };
}
