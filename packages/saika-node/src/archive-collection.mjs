// SPDX-License-Identifier: MIT
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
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

export function readFiledCollection(db, identity, filing, afterOrder) {
  const source = readCollectionPlan(db, identity, filing);
  const { plan, segments, scope, filingOrder } = source;
  const { workspaceId } = identity;
  const { caseId, planDigest } = filing;
  const blobs = new BlobStore(db, { readOnly: true });
  let invalidRecords = 0;
  const inputsAvailable = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='archived_result_inputs'")
    .get();
  if (inputsAvailable) {
    const inputs = db.prepare(
      `SELECT i.job, i.venue, i.epoch, i.recorder, i.source_command FROM archived_result_inputs i
       JOIN commands c ON c.id=i.command
       WHERE i.workspace=? AND i.scope=? AND c.rowid>? ORDER BY c.rowid`,
    );
    for (const row of inputs.iterate(workspaceId, plan.scopeId, Math.max(afterOrder ?? filingOrder, filingOrder))) {
      const submitted = parseWireJson(row.source_command);
      const owner = JSON.parse(row.recorder).principalId;
      const recordDigest = submitted.payload.sourceArtifactDigest;
      let bytes;
      try {
        bytes = documentBytes(blobs, workspaceId, owner, recordDigest, scope, recordType);
      } catch (error) {
        if (error.code === 'NOT_FOUND') continue;
        throw error;
      }
      let record;
      try {
        if (bytes) {
          const { eventDigest, ...envelope } = validateRecord('CaptureRecord', parseWireJson(bytes));
          if (envelope.workspaceId === workspaceId && authorityPayloadDigest(envelope) === eventDigest)
            record = envelope;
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
      if (!matched.firstObserved || BigInt(record.captureSeq) < BigInt(matched.firstObserved.captureSeq))
        matched.firstObserved = {
          importId: row.job,
          recordDigest,
          eventId: record.eventId,
          captureSeq: record.captureSeq,
        };
    }
  }
  const sources = [...segments.values()];
  const required = sources.filter((r) => r.segment.requirement === 'REQUIRED');
  const missingRequiredSegmentIds = required.filter((r) => !r.firstObserved).map((r) => r.segment.segmentId);
  return {
    caseId,
    planId: plan.planId,
    planDigest,
    sources,
    missingRequiredSegmentIds,
    invalidRecords,
    state: missingRequiredSegmentIds.length
      ? 'REQUIRED_SOURCE_UNOBSERVED'
      : required.length
        ? 'REQUIRED_SOURCES_OBSERVED'
        : 'NO_REQUIRED_SOURCES',
  };
}
