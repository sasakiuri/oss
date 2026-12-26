// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on a verified archive snapshot and on the live ledger, through the office inventory.
import { createHash } from 'node:crypto';

import { canonicalWireValue, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { containsScope } from '../../procedure-validation.mjs';
import { RecordIntegrityError, validateRecord } from '../../wire.mjs';
import { CaseEntries } from '../cases/case-entries.mjs';
import { meetReceipts } from '../cases/case-receipts.mjs';
import { hasDecisionClosure } from '../cases/procedure-records.mjs';
import { BlobStore, wireDocumentBytes } from '../evidence/blob-store.mjs';

export function meetCaseDispositions(db, workspaceId, meetId, ids) {
  const remaining = new Set(ids.map((id) => validateRecord('Id', id)));
  if (remaining.size !== ids.length) throw new RecordIntegrityError('Duplicate unresolved disposition ID.');
  const entries = new CaseEntries(db, { readOnly: true });
  const blobs = new BlobStore(db, { readOnly: true });
  const result = [];
  const external = new Map();
  const lookup = db.prepare(
    "SELECT owner,scope,expected_digest FROM blob_uploads WHERE workspace=? AND upload_id=? AND state='VERIFIED'",
  );
  const supportingScopes = db.prepare(
    "SELECT scope FROM blob_uploads WHERE workspace=? AND expected_digest=? AND state='VERIFIED'",
  );
  for (const id of remaining) {
    const row = lookup.get(workspaceId, id);
    if (!row) continue; // A referral ID identifies a handover recorded directly in the case.
    const scope = JSON.parse(row.scope);
    if (scope.meetId !== meetId) throw new RecordIntegrityError('Disposition paper belongs to a different meet.');
    const bytes = wireDocumentBytes(blobs.content(workspaceId, row.owner, row.expected_digest, scope));
    if (!bytes) throw new RecordIntegrityError('Disposition paper exceeds the wire size limit.');
    const paper = validateRecord('FiledMeetDisposition', parseWireJson(bytes));
    if (paper.workspaceId !== workspaceId || paper.meetId !== meetId || external.has(paper.caseId))
      throw new RecordIntegrityError('Conflicting case disposition or meet.');
    external.set(paper.caseId, { id, paper, scope, digest: row.expected_digest });
  }
  for (const { record } of meetReceipts(db, workspaceId, meetId)) {
    const caseRecord = entries.project(workspaceId, JSON.parse(record));
    const { caseId, caseRevision, caseDigest, closureRecord, lifecycle } = caseRecord;
    if (hasDecisionClosure(caseRecord)) continue;
    const source = external.get(caseId);
    const registered =
      lifecycle === 'CLOSED' &&
      closureRecord &&
      typeof closureRecord === 'object' &&
      'handover' in closureRecord &&
      closureRecord.handover;
    if (registered) {
      if (source || !remaining.delete(registered.referralId))
        throw new RecordIntegrityError('The recorded case handover disposition is required: ' + caseId);
      result.push({
        caseId,
        caseRevision,
        caseDigest,
        dispositionId: registered.referralId,
        disposition: 'TRANSFERRED',
        reason: closureRecord.reason,
        closedByPersonId: closureRecord.closedByPersonId,
        closedAt: closureRecord.closedAt,
        handover: registered,
      });
    } else {
      if (!source) throw new RecordIntegrityError('An unresolved case disposition required: ' + caseId);
      const { id, paper, scope, digest } = source;
      if (
        paper.caseRevision !== caseRevision ||
        paper.caseDigest !== caseDigest ||
        !containsScope(scope, caseRecord.scope)
      )
        throw new RecordIntegrityError('Disposition does not match the current case revision and scope.');
      for (const ref of [
        ...paper.authorityEvidence,
        ...paper.notificationEvidence,
        ...(paper.acceptanceEvidence ?? []),
      ])
        if (
          !supportingScopes
            .iterate(workspaceId, ref.digest)
            .some((r) => containsScope(JSON.parse(r.scope), caseRecord.scope))
        )
          throw new RecordIntegrityError('Disposition evidence is missing from the case scope.');
      if (paper.disposition === 'TRANSFERRED' && (!paper.acceptanceEvidence?.length || !paper.nextAction?.trim()))
        throw new RecordIntegrityError('Transferred case disposition requires acceptance evidence and a next action.');
      if (paper.disposition === 'ABANDONED' && (paper.acceptanceEvidence || paper.nextAction))
        throw new RecordIntegrityError('Abandoned case disposition cannot record a transfer.');
      remaining.delete(id);
      result.push({ ...paper, dispositionId: id, documentDigest: digest });
    }
  }
  if (remaining.size) throw new RecordIntegrityError('Unexpected case disposition ID.');
  return result;
}

export function caseDispositionSummary(rows) {
  const hash = createHash('sha256');
  for (const row of rows) hash.update(canonicalWireValue(row)).update('\n');
  return { dispositionIds: rows.map((r) => r.dispositionId), digest: 'sha256:' + hash.digest('hex') };
}

export function officeCommandFrontier(db) {
  const hash = createHash('sha256');
  let count = 0;
  for (const r of db.prepare('SELECT id,principal,digest FROM commands ORDER BY id').iterate()) {
    hash.update(JSON.stringify([r.id, r.principal, r.digest])).update('\n');
    count++;
  }
  // A chunk can advance an unfinished transfer without committing another command.
  for (const r of db
    .prepare(
      "SELECT workspace,upload_id,accepted_offset,state FROM blob_uploads WHERE state IN ('OPEN','FAILED') ORDER BY workspace,upload_id",
    )
    .iterate())
    hash.update(JSON.stringify([r.workspace, r.upload_id, r.accepted_offset, r.state])).update('\n');
  return { count, digest: 'sha256:' + hash.digest('hex') };
}
