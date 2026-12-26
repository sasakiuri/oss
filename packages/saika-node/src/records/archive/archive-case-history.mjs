// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on verified archive snapshots (archive.mjs compare-case).
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { readClerkAttribution } from '@sasakiuri/saika-protocol/v3/clerk-attribution';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { validateRecord } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';

export function readArchivedCase(db, { workspaceId, meetId }, caseId) {
  const writer = hasTable(db, 'procedure_owner')
    ? db.prepare('SELECT node AS nodeId,epoch AS ownerEpoch FROM procedure_owner WHERE singleton=1').get()
    : undefined;
  if (writer) {
    validateRecord('Id', writer.nodeId);
    validateRecord('Id', writer.ownerEpoch);
  }
  const revisions = [];
  const receipt = filedReceipt(db, workspaceId, caseId, { meetId });
  if (receipt) {
    /** @type {any} The receipt is checked against the archive index below. */
    const original = readClerkAttribution(JSON.parse(receipt.record), 'enteredBy');
    if (original.caseId !== caseId || original.scope.meetId !== meetId || original.caseRevision !== '1')
      throw new Error('Case receipt identity differs from the archive index');
    validateRecord('Digest', original.caseDigest);
    revisions.push({
      revision: '1',
      kind: 'RECEIPT',
      receiptNumber: original.receiptNumber,
      caseDigest: original.caseDigest,
      sourceDigest: receipt.receipt_digest,
      recordDigest: digest(original),
    });
    const queries = [
      `SELECT revision, operation AS kind,entry_id AS entryId, case_digest AS caseDigest,
        record_digest AS recordDigest,record_bytes AS contents FROM case_entries WHERE workspace=:workspace AND case_id=:caseId`,
    ];
    if (hasTable(db, 'procedure_case_changes'))
      queries.push(
        `SELECT revision,'PROCEDURE' AS kind,json_extract(record,'$.decisionHeadId') AS entryId,
        json_extract(record,'$.caseDigest') AS caseDigest,NULL AS recordDigest,record AS contents
        FROM procedure_case_changes WHERE workspace=:workspace AND case_id=:caseId`,
      );
    const query = db.prepare(
      'SELECT CAST(revision AS TEXT) AS version,kind,entryId,caseDigest,recordDigest,contents FROM (' +
        queries.join(' UNION ALL ') +
        ') ORDER BY revision',
    );
    for (const row of query.iterate({ workspace: workspaceId, caseId })) {
      if (BigInt(row.version) !== BigInt(revisions.length) + 1n)
        throw new Error('Case history contains missing or duplicate revisions');
      const sourceDigest = 'sha256:' + createHash('sha256').update(row.contents).digest('hex');
      if (row.recordDigest !== null) {
        const chained = digest({
          previousCaseDigest: revisions.at(-1).caseDigest,
          revision: row.version,
          recordDigest: sourceDigest,
        });
        if (row.recordDigest !== sourceDigest || row.caseDigest !== chained)
          throw new Error('Case entry differs from its recorded history');
      }
      validateRecord('Digest', row.caseDigest);
      revisions.push({
        revision: row.version,
        kind: row.kind,
        ...(row.kind === 'PROCEDURE' ? { decisionHeadId: row.entryId } : { entryId: row.entryId }),
        caseDigest: row.caseDigest,
        sourceDigest,
      });
    }
  }
  return { writer: writer ?? null, revisions };
}

export function compareArchivedCases(left, right, caseId) {
  const { workspaceId, meetId } = left.manifest.metadata;
  if (right.manifest.metadata.workspaceId !== workspaceId || right.manifest.metadata.meetId !== meetId)
    throw new Error('Archives belong to a different workspace or meet');
  const a = left.history.revisions,
    b = right.history.revisions;
  let common = 0;
  while (common < a.length && common < b.length && isDeepStrictEqual(a[common], b[common])) common++;
  const leftChange = a[common] ?? null,
    rightChange = b[common] ?? null;
  let state = 'MATCH';
  if (!a.length && !b.length) state = 'MISSING';
  else if (leftChange && rightChange) state = 'DIVERGED';
  else if (leftChange) state = 'LEFT_ONLY_REVISIONS';
  else if (rightChange) state = 'RIGHT_ONLY_REVISIONS';
  const summary = ({ manifest, history }) => ({
    archiveSha256: manifest.file.sha256,
    writer: history.writer,
    head: history.revisions.at(-1) ?? null,
  });
  return {
    workspaceId,
    meetId,
    caseId,
    left: summary(left),
    right: summary(right),
    state,
    commonThrough: common ? String(common) : null,
    firstDifference: leftChange || rightChange ? { left: leftChange, right: rightChange } : null,
  };
}
