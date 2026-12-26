// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { authorityPayloadDigest } from './procedure-validation.mjs';
import { wireDocumentBytes } from './records/evidence/blob-store.mjs';
import { ApiError, validateRecord } from './wire.mjs';

const mediaType = 'application/vnd.saika.archived-record-index+json';

function filedSourceIndex(blobs, workspace, owner, scope, refs = []) {
  let found;
  for (const digest of new Set(refs.map((ref) => ref.digest))) {
    let file;
    try {
      file = blobs.content(workspace, owner, digest, scope, mediaType);
    } catch (error) {
      if (error.code === 'NOT_FOUND') continue;
      throw error;
    }
    if (found) throw new ApiError(409, 'ARCHIVE_SOURCE_INDEX_AMBIGUOUS');
    found = { file, indexDigest: digest };
  }
  return found;
}

function readIndex(venues, source, workspaceId, venueId, scope, originalDigest) {
  const { file, indexDigest } = source;
  const bytes = wireDocumentBytes(file);
  if (!bytes) throw new ApiError(422, 'ARCHIVE_SOURCE_INDEX_TOO_LARGE');
  if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== indexDigest)
    throw new ApiError(503, 'STORAGE_FAULT');
  const index = validateRecord('ArchivedSourceIndex', parseWireJson(bytes));
  const { document } = index;
  if (
    document.workspaceId !== workspaceId ||
    document.meetId !== scope.meetId ||
    document.venueId !== venueId ||
    document.documentDigest !== originalDigest
  )
    throw new ApiError(409, 'ARCHIVE_SOURCE_INDEX_SCOPE_MISMATCH');
  if (!venues.config.venueRecordKeys) throw new ApiError(409, 'ARCHIVE_SOURCE_INDEX_AUTHORITY_REQUIRED');
  venues.config.venueRecordKeys.verifySourceIndex(index);
  const keys = new Map(document.records.map(({ key, revisionDigest }) => [JSON.stringify(key), revisionDigest]));
  if (keys.size !== document.records.length) throw new ApiError(409, 'ARCHIVE_SOURCE_INDEX_AMBIGUOUS');
  return { document, indexDigest, keys };
}

export async function verifyFiledSourceIndex(venues, actor, scope, input) {
  const { workspaceId, venueId, principalId } = actor;
  const source = filedSourceIndex(venues.blobs, workspaceId, principalId, scope, input.evidenceRefs);
  if (!source) return null;
  const index = readIndex(venues, source, workspaceId, venueId, scope, input.sourceArtifactDigest);
  const file = venues.blobs.content(workspaceId, principalId, input.sourceArtifactDigest, scope);
  const spans = index.document.records.map((record) => record.excerpt).sort((a, b) => a.offset - b.offset);
  let end = 0;
  for (const span of spans) {
    if (span.offset < end || span.length > file.size - span.offset)
      throw new ApiError(409, 'ARCHIVE_SOURCE_EXCERPT_INVALID');
    end = span.offset + span.length;
  }
  let offset = 0;
  let i = 0;
  let hash = createHash('sha256');
  for (const chunk of file.chunks) {
    const nextOffset = offset + chunk.length;
    while (i < spans.length && spans[i].offset < nextOffset) {
      const span = spans[i];
      const until = span.offset + span.length;
      hash.update(chunk.subarray(Math.max(0, span.offset - offset), Math.min(chunk.length, until - offset)));
      if (until > nextOffset) break;
      if ('sha256:' + hash.digest('hex') !== span.digest) throw new ApiError(409, 'ARCHIVE_SOURCE_EXCERPT_INVALID');
      i++;
      if (i === spans.length) return source.indexDigest;
      hash = createHash('sha256');
    }
    offset = nextOffset;
    await setImmediate();
  }
  throw new ApiError(409, 'ARCHIVE_SOURCE_EXCERPT_INVALID');
}

function retainedIndex(venues, row, scope, indexDigest) {
  if (!indexDigest) return null;
  const input = parseWireJson(row.source_command).payload;
  const owner = JSON.parse(row.recorder).principalId;
  const file = venues.blobs.content(row.workspace, owner, indexDigest, scope, mediaType);
  return readIndex(venues, { file, indexDigest }, row.workspace, row.venue, scope, input.sourceArtifactDigest);
}

export function compareArchivedSourceIndexes(venues, reference, incoming, scope, priorDigest, incomingDigest) {
  const prior = retainedIndex(venues, reference, scope, priorDigest);
  const next = retainedIndex(venues, incoming, scope, incomingDigest);
  if (!prior && !next) return null;
  if (!prior || !next) throw new ApiError(409, 'ARCHIVE_SOURCE_INDEX_REQUIRED');
  const a = prior.document;
  const b = next.document;
  if (a.routeId === b.routeId || a.deliveryId === b.deliveryId)
    throw new ApiError(409, 'ARCHIVE_DISTINCT_DELIVERIES_REQUIRED');
  let outcome;
  let matchingRecords = [];
  if (a.installation !== b.installation || a.generation !== b.generation) outcome = 'DIFFERENT_SOURCE';
  else if (a.semanticRevision !== b.semanticRevision) outcome = 'DIFFERENT_REVISION';
  else {
    matchingRecords = b.records
      .filter(({ key, revisionDigest }) => prior.keys.get(JSON.stringify(key)) === revisionDigest)
      .map(({ key, revisionDigest }) => ({
        key,
        originRecordDigest: authorityPayloadDigest({
          installation: a.installation,
          generation: a.generation,
          semanticRevision: a.semanticRevision,
          key,
          revisionDigest,
        }),
      }));
    if (!matchingRecords.length) outcome = 'NO_OVERLAP';
    else if (matchingRecords.length === prior.keys.size && matchingRecords.length === next.keys.size)
      outcome = 'SAME_RECORDS';
    else outcome = 'PARTIAL_OVERLAP';
  }
  return {
    referenceInputId: reference.job,
    referenceIndexDigest: prior.indexDigest,
    incomingIndexDigest: next.indexDigest,
    outcome,
    referenceCount: prior.keys.size,
    incomingCount: next.keys.size,
    referenceRouteId: a.routeId,
    incomingRouteId: b.routeId,
    matchingRecords,
  };
}
