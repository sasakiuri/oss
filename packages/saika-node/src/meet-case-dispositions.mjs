// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { canonicalizeWireJson, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { BlobStore } from './blob-store.mjs';
import { CaseEntries } from './case-entries.mjs';
import { containsScope } from './rule-manifest.mjs';
import { validateRecord } from './wire.mjs';

export function meetCaseDispositions(db, workspaceId, meetId, ids) {
  const remaining = new Set(ids.map((id) => validateRecord('Id', id)));
  if (remaining.size !== ids.length) throw new Error('Duplicate unresolved disposition ID.');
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
    if (scope.meetId !== meetId) throw new Error('Disposition paper belongs to a different meet.');
    const file = blobs.content(workspaceId, row.owner, row.expected_digest, scope);
    if (file.size > 256 * 1024) throw new Error('Disposition paper exceeds the wire size limit.');
    const paper = validateRecord('FiledMeetDisposition', parseWireJson(Buffer.concat([...file.chunks])));
    if (paper.workspaceId !== workspaceId || paper.meetId !== meetId || external.has(paper.caseId))
      throw new Error('Conflicting case disposition or meet.');
    external.set(paper.caseId, { id, paper, scope, digest: row.expected_digest });
  }
  for (const { record } of db
    .prepare('SELECT record FROM case_receipts WHERE workspace=? AND meet_id=? ORDER BY case_id')
    .iterate(workspaceId, meetId)) {
    const caseRecord = entries.project(workspaceId, JSON.parse(record));
    const { caseId, caseRevision, caseDigest, closureRecord, lifecycle } = caseRecord;
    if (lifecycle === 'CLOSED' && ['RESOLVED', 'INADMISSIBLE', 'WITHDRAWAL_ACCEPTED'].includes(closureRecord?.closure))
      continue;
    const source = external.get(caseId);
    const registered = lifecycle === 'CLOSED' && closureRecord?.handover;
    if (registered) {
      if (source || !remaining.delete(registered.referralId))
        throw new Error('The recorded case handover disposition is required: ' + caseId);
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
      if (!source) throw new Error('An unresolved case disposition required: ' + caseId);
      const { id, paper, scope, digest } = source;
      if (
        paper.caseRevision !== caseRevision ||
        paper.caseDigest !== caseDigest ||
        !containsScope(scope, caseRecord.scope)
      )
        throw new Error('Disposition does not match the current case revision and scope.');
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
          throw new Error('Disposition evidence is missing from the case scope.');
      if (paper.disposition === 'TRANSFERRED' && (!paper.acceptanceEvidence?.length || !paper.nextAction?.trim()))
        throw new Error('Transferred case disposition requires acceptance evidence and a next action.');
      if (paper.disposition === 'ABANDONED' && (paper.acceptanceEvidence || paper.nextAction))
        throw new Error('Abandoned case disposition cannot record a transfer.');
      remaining.delete(id);
      result.push({ ...paper, dispositionId: id, documentDigest: digest });
    }
  }
  if (remaining.size) throw new Error('Unexpected case disposition ID.');
  return result;
}

export function caseDispositionSummary(rows) {
  const hash = createHash('sha256');
  for (const row of rows) hash.update(canonicalizeWireJson(Buffer.from(JSON.stringify(row)))).update('\n');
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
