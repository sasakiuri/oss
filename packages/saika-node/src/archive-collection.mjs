// SPDX-License-Identifier: MIT
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { archiveRecoveryRequest } from './archive-sequence-ranges.mjs';
import { BlobStore } from './blob-store.mjs';
import { authorityPayloadDigest } from './procedure-validation.mjs';
import { validateRecord } from './wire.mjs';

const planType = 'application/vnd.saika.collection-plan+json';
const recordType = 'application/vnd.saika.capture-record+json';

function documentBytes(blobs, workspaceId, owner, digest, scope, type) {
  const file = blobs.content(workspaceId, owner, digest, scope, type);
  return file.size <= 262144 ? Buffer.concat([...file.chunks]) : null;
}

/** Resolves the immutable filing and validates its original collection plan. */
export function readCollectionPlan(db, { workspaceId, meetId }, { caseId, planDigest }) {
  const receipt = db
    .prepare(
      `SELECT r.owner,r.record,c.rowid AS filing_order FROM case_receipts r
      JOIN commands c ON c.id=json_extract(CAST(r.source_command AS TEXT),'$.commandId')
      WHERE r.workspace=? AND r.meet_id=? AND r.case_id=?`,
    )
    .get(workspaceId, meetId, caseId);
  if (!receipt) throw new Error('Collection plan filing or its recorded order unavailable');
  const original = JSON.parse(receipt.record);
  if (!original.evidenceRefs.some((ref) => ref.kind === 'DOCUMENT' && ref.digest === planDigest))
    throw new Error('The selected plan is not part of the original filing');
  const blobs = new BlobStore(db, { readOnly: true });
  const bytes = documentBytes(blobs, workspaceId, receipt.owner, planDigest, original.scope, planType);
  if (!bytes) throw new Error('Filed collection plan exceeds the wire record size limit');
  const plan = parseWireJson(bytes);
  validateRecord('Id', plan.planId);
  validateRecord('Id', plan.scopeId);
  if (
    plan.workspaceId !== workspaceId ||
    plan.meetId !== meetId ||
    !Array.isArray(plan.segments) ||
    !plan.segments.length
  )
    throw new Error('The filed collection plan does not identify this workspace, meet, and its expected sources');
  const segments = new Map();
  for (const item of plan.segments) {
    const segment = validateRecord('Segment', item);
    if (segments.has(segment.segmentId)) throw new Error('Duplicate segment in the filed collection plan');
    segments.set(segment.segmentId, { segment, firstObserved: null });
  }
  return { plan, segments, scope: original.scope, filingOrder: receipt.filing_order };
}

// Older archives may contain only one of these filing routes.
function* collectionOriginals(db, workspaceId, scopeId, boundary) {
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  const queries = [];
  if (table.get('archived_result_inputs')) {
    queries.push(`SELECT 'importId' AS referenceKind, i.job AS referenceId, i.venue, i.epoch,
      json_extract(i.recorder,'$.principalId') AS owner,
      json_extract(CAST(i.source_command AS TEXT),'$.payload.sourceArtifactDigest') AS recordDigest,
      c.rowid AS recorded_order
      FROM archived_result_inputs i JOIN commands c ON c.id=i.command
      WHERE i.workspace=$workspace AND i.scope=$scope AND c.rowid>$boundary`);
  }
  if (table.get('venue_qualification_results') && table.get('venue_result_members')) {
    // Only originals cited by an entry in a verified owner's signed edition count.
    queries.push(`SELECT DISTINCT 'submissionId' AS referenceKind, s.id AS referenceId, s.venue, s.epoch,
      c.principal AS owner, json_extract(q.record,'$.sourceDigest') AS recordDigest, c.rowid AS recorded_order
      FROM venue_result_submissions s
      JOIN commands c ON c.id=json_extract(CAST(s.source_command AS TEXT),'$.commandId')
      JOIN venue_result_members m ON m.workspace=s.workspace AND m.submission=s.id
      JOIN venue_qualification_results q ON q.workspace=m.workspace AND q.version=m.version
      JOIN json_each(s.record,'$.artifactRefs') a
        ON json_extract(a.value,'$.digest')=json_extract(q.record,'$.sourceDigest')
      WHERE s.workspace=$workspace AND s.scope=$scope AND c.rowid>$boundary
        AND json_type(s.record,'$.ownerAttestation')='object'
        AND json_extract(a.value,'$.mediaType')='application/vnd.saika.capture-record+json'`);
  }
  if (queries.length) {
    const rows = db.prepare(queries.join(' UNION ALL ') + ' ORDER BY recorded_order, recordDigest');
    yield* rows.iterate({ workspace: workspaceId, scope: scopeId, boundary });
  }
}

export function readFiledCollection(db, identity, filing, afterOrder) {
  const source = readCollectionPlan(db, identity, filing);
  const { plan, segments, scope, filingOrder } = source;
  const { workspaceId } = identity;
  const { caseId, planDigest } = filing;
  const blobs = new BlobStore(db, { readOnly: true });
  const sealed = new Map();
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='archived_collection_seals'").get()) {
    const heads = db.prepare(`SELECT s.record,c.rowid AS boundary FROM archived_collection_seals s
      JOIN scheduled_run_collections p USING(workspace,plan) JOIN commands c ON c.id=p.boundary_command
      WHERE s.workspace=? AND s.plan=? AND p.case_id=? AND p.digest=? AND NOT EXISTS
        (SELECT 1 FROM archived_collection_seals n WHERE n.workspace=s.workspace AND n.plan=s.plan AND n.segment=s.segment AND n.revision>s.revision)`);
    for (const { record, boundary } of heads.iterate(workspaceId, plan.planId, caseId, planDigest)) {
      const seal = JSON.parse(record);
      sealed.set(seal.segmentId, { seal, boundary, observed: new Map() });
    }
  }
  let invalidRecords = 0;
  const boundary = Math.max(afterOrder ?? filingOrder, filingOrder);
  for (const row of collectionOriginals(db, workspaceId, plan.scopeId, boundary)) {
    const { recordDigest } = row;
    let bytes;
    try {
      bytes = documentBytes(blobs, workspaceId, row.owner, recordDigest, scope, recordType);
    } catch (error) {
      if (error.code === 'NOT_FOUND') continue;
      throw error;
    }
    let record;
    try {
      if (bytes) {
        const { eventDigest, ...envelope } = validateRecord('CaptureRecord', parseWireJson(bytes));
        if (envelope.workspaceId === workspaceId && authorityPayloadDigest(envelope) === eventDigest) record = envelope;
      }
    } catch (error) {
      if (!(
        error instanceof SyntaxError ||
        error instanceof RangeError ||
        error instanceof TypeError ||
        error.code === 'INVALID_RECORD'
      ))
        throw error;
    }
    if (!record) {
      invalidRecords++;
      continue;
    }
    const matched = segments.get(record.bindingSegmentId);
    if (!matched) continue;
    const { segment } = matched;
    // Only the registered origin's own filing establishes its generation. A different venue may forward the same bytes.
    if (
      row.venue !== record.originSourceId ||
      row.epoch !== segment.sourceGeneration ||
      record.originSourceId !== segment.sourceInstanceId ||
      record.streamId !== segment.streamId ||
      BigInt(record.captureSeq) < BigInt(segment.firstSeq)
    )
      continue;
    const end = sealed.get(record.bindingSegmentId);
    if (end && row.recorded_order > end.boundary) {
      const known = end.observed.get(record.captureSeq);
      end.observed.set(record.captureSeq, known === undefined || known === recordDigest ? recordDigest : null);
    }
    if (!matched.firstObserved || BigInt(record.captureSeq) < BigInt(matched.firstObserved.captureSeq))
      matched.firstObserved = {
        [row.referenceKind]: row.referenceId,
        recordDigest,
        eventId: record.eventId,
        captureSeq: record.captureSeq,
      };
  }
  for (const [id, { seal, observed }] of sealed) {
    const row = segments.get(id);
    row.recoveryRequest = archiveRecoveryRequest(seal, row.segment.sourceInstanceId, observed);
  }
  const sources = [...segments.values()];
  const required = sources.filter((r) => r.segment.requirement === 'REQUIRED');
  const missingRequiredSegmentIds = required
    .filter((r) => !r.firstObserved && r.recoveryRequest?.state !== 'COMPLETE')
    .map((r) => r.segment.segmentId);
  const recoveryPending = required.filter((r) => r.recoveryRequest && r.recoveryRequest.state !== 'COMPLETE');
  return {
    caseId,
    planId: plan.planId,
    planDigest,
    sources,
    missingRequiredSegmentIds,
    invalidRecords,
    ...(sealed.size > 0 ? { unresolvedSealedSegmentIds: recoveryPending.map((r) => r.segment.segmentId) } : {}),
    state: recoveryPending.length
      ? 'SEALED_SOURCE_RECONCILIATION_REQUIRED'
      : missingRequiredSegmentIds.length
        ? 'REQUIRED_SOURCE_UNOBSERVED'
        : !required.length
          ? 'NO_REQUIRED_SOURCES'
          : required.every((r) => r.recoveryRequest?.state === 'COMPLETE')
            ? 'REQUIRED_SOURCES_RECONCILED'
            : 'REQUIRED_SOURCES_OBSERVED',
  };
}
