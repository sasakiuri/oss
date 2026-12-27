// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, requireValue, validateRecord, wireRecordLimit } from '../../wire.mjs';

import { maxOfficialResultBytes, readOfficialResult } from './official-result-xml.mjs';
import { ruleBasis } from './venue-result-registers.mjs';

/** @typedef {import('@sasakiuri/saika-protocol/v3').VenueResultSheet} Sheet */
/** @typedef {import('@sasakiuri/saika-protocol/v3').SubmitVenueResultCommand['payload']['manifest']} Manifest */
/** @typedef {Omit<Sheet, 'entries'>} Header */
/** @typedef {Map<string, Sheet['entries'][number]>} Entries */
/** @typedef {Pick<Sheet, 'workspaceId' | 'meetId' | 'scopeId' | 'venueId' | 'sourceEpoch'>} VenueIdentity */
/**
 * @typedef {object} Submission
 * @property {VenueIdentity & {principalId: string}} actor
 * @property {import('./venue-result-registers.mjs').VenueResultPlan} plan
 * @property {import('./venue-result-registers.mjs').RegisteredVenue} venue
 * @property {string} submissionId
 * @property {Manifest} manifest
 */

const sheetType = 'application/vnd.saika.venue-results+json';

function sameIds(actual, expected) {
  return (
    actual.length === expected.size && new Set(actual).size === actual.length && actual.every((id) => expected.has(id))
  );
}

/** @param {Manifest} manifest */
function verifyManifest(manifest, venue) {
  requireValue(sameIds(manifest.entryIds, venue.entries), 'VENUE_ENTRY_REGISTER_CHANGED');
  const basis = ruleBasis(manifest.dependencies);
  requireValue(
    new Set(manifest.dependencies.map((d) => JSON.stringify([d.kind, d.id]))).size === manifest.dependencies.length &&
      new Set(manifest.unresolvedCaseIds).size === manifest.unresolvedCaseIds.length,
    'DUPLICATE_VENUE_INPUT',
    422,
  );
  return basis;
}

function readSheet(file, expectedDigest) {
  requireValue(file.size <= wireRecordLimit, 'VENUE_SHEET_TOO_LARGE', 413);
  const bytes = Buffer.concat([...file.chunks]);
  requireValue('sha256:' + createHash('sha256').update(bytes).digest('hex') === expectedDigest, 'STORAGE_FAULT', 503);
  let parsed;
  try {
    parsed = parseWireJson(bytes);
  } catch {
    throw new ApiError(422, 'INVALID_VENUE_SHEET');
  }
  return validateRecord('VenueResultSheet', parsed);
}

/**
 * @param {Header} header
 * @param {Header | undefined} origin
 * @param {Submission} request
 */
function verifyHeader(header, origin, { actor, submissionId, plan }) {
  const { workspaceId, meetId, scopeId, venueId, sourceEpoch } = actor;
  requireValue(
    header.workspaceId === workspaceId &&
      header.meetId === meetId &&
      header.scopeId === scopeId &&
      header.venueId === venueId &&
      header.sourceEpoch === sourceEpoch &&
      header.submissionId === submissionId &&
      header.registerDigest === plan.registerDigest,
    'VENUE_SHEET_IDENTITY_MISMATCH',
  );
  requireValue(
    !origin ||
      (origin.sourceRevision === header.sourceRevision && origin.previousSubmissionId === header.previousSubmissionId),
    'VENUE_SHEET_LINEAGE_CONFLICT',
  );
}

/**
 * @param {Sheet['entries']} rows
 * @param {Submission} request
 * @param {Entries} entries
 * @param {Set<string>} versions
 */
function addEntries(rows, { venue, plan }, entries, versions) {
  for (const row of rows) {
    requireValue(
      venue.entries.has(row.entryId) &&
        !entries.has(row.entryId) &&
        !versions.has(row.resultRevisionId) &&
        row.reportedResult.trim().length,
      'INVALID_VENUE_RESULT_ENTRY',
      422,
    );
    const assigned = plan.timetable?.attempts.get(row.attemptId);
    requireValue(
      plan.timetable ? assigned?.slot.entryId === row.entryId : row.attemptId === undefined,
      'ATTEMPT_ASSIGNMENT_REQUIRED',
      422,
    );
    entries.set(row.entryId, row);
    versions.add(row.resultRevisionId);
  }
}

function verifyExternalResult(manifest, originals, profile, entries) {
  const matches = manifest.artifactRefs.filter((a) => a.mediaType === 'application/xml');
  requireValue(matches.length === 1, 'EXTERNAL_RESULT_ORIGINAL_REQUIRED', 422);
  const file = originals.get(matches[0].digest);
  requireValue(file.size <= maxOfficialResultBytes, 'EXTERNAL_RESULT_TOO_LARGE', 413);
  const report = readOfficialResult(Buffer.concat([...file.chunks]), profile);
  requireValue(report.documentDigest === matches[0].digest, 'STORAGE_FAULT', 503);
  requireValue(report.rows.length === entries.size, 'EXTERNAL_RESULT_ROSTER_MISMATCH', 422);
  for (const { entryId, reportedResult } of report.rows) {
    const row = entries.get(entryId);
    const q = row?.qualification;
    requireValue(
      row?.reportedResult === reportedResult &&
        (!q ||
          (q.status === 'RANKED' &&
            q.sourceDigest === report.documentDigest &&
            q.totalX10 === Math.round(Number(reportedResult) * 10) &&
            q.innerTens === null &&
            q.seriesTotalsX10 === null)),
      'EXTERNAL_RESULT_VALUE_MISMATCH',
      422,
    );
  }
  return {
    version: report.version,
    documentDigest: report.documentDigest,
    profileDigest: digest(profile),
  };
}

// An original can cover several entries. Its chunks are a one-shot stream,
// including the XML stream that the official result reader already consumed.
function verifyQualificationSources(entries, originals, externalResult) {
  const referenced = new Set();
  for (const { qualification } of entries.values()) {
    if (qualification) referenced.add(qualification.sourceDigest);
  }
  for (const hash of referenced) {
    const file = originals.get(hash);
    requireValue(file && file.size > 0, 'QUALIFICATION_ORIGINAL_REQUIRED', 422);
    if (hash === externalResult?.documentDigest) continue;
    const actual = createHash('sha256');
    for (const chunk of file.chunks) actual.update(chunk);
    requireValue('sha256:' + actual.digest('hex') === hash, 'STORAGE_FAULT', 503);
  }
}

/**
 * Check the declared register and every artifact in manifest order before any result is written.
 * @param {Pick<import('../evidence/blob-store.mjs').BlobStore, 'content'>} blobs
 * @param {Submission} request
 */
export function readVenueResultSheets(blobs, request) {
  const { actor, plan, venue, manifest } = request;
  const basis = verifyManifest(manifest, venue);
  const seenArtifacts = new Set();
  /** @type {Entries} */
  const entries = new Map();
  const versions = new Set();
  const originals = new Map();
  /** @type {Header | undefined} */
  let origin;
  for (const artifact of manifest.artifactRefs) {
    requireValue(!seenArtifacts.has(artifact.digest), 'DUPLICATE_VENUE_ARTIFACT', 422);
    seenArtifacts.add(artifact.digest);
    const file = blobs.content(actor.workspaceId, actor.principalId, artifact.digest, plan.scope, artifact.mediaType);
    requireValue(String(file.size) === artifact.sizeBytes, 'VENUE_ARTIFACT_SIZE_MISMATCH');
    if (artifact.mediaType !== sheetType) {
      originals.set(artifact.digest, file);
      continue;
    }
    const { entries: rows, ...header } = readSheet(file, artifact.digest);
    verifyHeader(header, origin, request);
    origin = header;
    addEntries(rows, request, entries, versions);
  }
  requireValue(origin && sameIds(manifest.resultRevisionIds, versions), 'VENUE_RESULT_VERSIONS_UNVERIFIED');
  const externalResult = venue.external
    ? verifyExternalResult(manifest, originals, venue.external, entries)
    : undefined;
  verifyQualificationSources(entries, originals, externalResult);
  return { basis, origin, entries, externalResult };
}
