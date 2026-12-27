// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { readVenueResultRegisters } from '../src/records/results/venue-result-registers.mjs';
import { readVenueResultSheets } from '../src/records/results/venue-result-sheets.mjs';
import { wireRecordLimit } from '../src/wire.mjs';

const hash = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const sheetType = 'application/vnd.saika.venue-results+json';

function submission(external = false) {
  const principalId = randomUUID();
  const identity = {
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    scopeId: randomUUID(),
    venueId: randomUUID(),
    sourceEpoch: randomUUID(),
  };
  const { meetId, scopeId, venueId, sourceEpoch } = identity;
  const rows = ['614.3', '597.2'].map((reportedResult) => ({
    entryId: randomUUID(),
    resultRevisionId: randomUUID(),
    reportedResult,
  }));
  const entryIds = rows.map((row) => row.entryId);
  const profile = {
    format: 'ODF_2024_OFFICIAL_POINTS',
    competitionCode: 'MEET',
    documentCode: 'RESULT',
    source: 'DESK',
    feedFlag: 'T',
    competitors: entryIds.map((entryId, index) => ({ entryId, code: String(index + 1) })),
  };
  const scope = { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const register = {
    scopeId,
    scope,
    ruleDependencies: [{ kind: 'RULE', id: randomUUID(), revision: '1', digest: digest('rule') }],
    venues: [{ venueId, sourceEpoch, entryIds, ...(external && { externalResultSource: profile }) }],
  };
  const plan = readVenueResultRegisters(null, null, { meetId, venueResultRegisters: [register] }).get(scopeId);
  const venue = plan.byVenue.get(venueId);
  const submissionId = randomUUID();
  const header = {
    ...identity,
    submissionId,
    sourceRevision: '1',
    previousSubmissionId: null,
    registerDigest: plan.registerDigest,
  };
  const files = new Map();
  const attach = (mediaType, bytes, expected = hash(bytes)) => {
    files.set(expected, { bytes, mediaType });
    return { mediaType, sizeBytes: String(bytes.length), digest: expected, rendererDigest: digest('renderer') };
  };
  const sheet = (entries, changes = {}) =>
    attach(sheetType, Buffer.from(JSON.stringify({ ...header, ...changes, entries })));
  function read(...artifactRefs) {
    const blobs = {
      content(workspace, owner, key, requiredScope, mediaType) {
        const { bytes, mediaType: storedType } = files.get(key);
        assert.deepEqual(
          [workspace, owner, requiredScope, mediaType],
          [identity.workspaceId, principalId, scope, storedType],
        );
        function* chunks() {
          yield bytes.subarray(0, 2);
          yield bytes.subarray(2);
        }
        return { size: bytes.length, chunks: chunks() };
      },
    };
    const manifest = {
      meetId,
      venueId,
      entryIds,
      resultRevisionIds: rows.map((row) => row.resultRevisionId),
      dependencies: plan.basis,
      unresolvedCaseIds: [],
      artifactRefs,
    };
    return readVenueResultSheets(blobs, { actor: { ...identity, principalId }, plan, venue, submissionId, manifest });
  }
  return { attach, sheet, header, rows, read, plan, venue };
}

test('sheets share lineage, unique entries and result versions across the whole submission', () => {
  const {
    rows: [a, b],
    read,
    sheet,
    header,
  } = submission();
  const first = sheet([a]);
  const result = read(first, sheet([b]));
  assert.deepEqual(result.origin, header);
  assert.deepEqual([...result.entries.values()], [a, b]);
  assert.throws(() => read(first, sheet([a], { sourceRevision: '2' })), { code: 'VENUE_SHEET_LINEAGE_CONFLICT' });
  assert.throws(() => read(first, sheet([b], { previousSubmissionId: randomUUID() })), {
    code: 'VENUE_SHEET_LINEAGE_CONFLICT',
  });
  for (const invalid of [
    { ...b, entryId: a.entryId },
    { ...b, resultRevisionId: a.resultRevisionId },
    { ...b, reportedResult: ' ' },
  ]) {
    assert.throws(() => read(first, sheet([invalid])), { code: 'INVALID_VENUE_RESULT_ENTRY', status: 422 });
  }
});

test('a filed attempt must identify the same registered entry', () => {
  const {
    rows: [a, b],
    read,
    sheet,
    plan,
  } = submission();
  const attemptId = randomUUID();
  const other = randomUUID();
  const assigned = sheet([
    { ...a, attemptId },
    { ...b, attemptId: other },
  ]);
  assert.throws(() => read(assigned), { code: 'ATTEMPT_ASSIGNMENT_REQUIRED' });
  plan.timetable = {
    revision: '1',
    attempts: new Map([
      [attemptId, { slot: a }],
      [other, { slot: b }],
    ]),
  };
  assert.throws(() => read(sheet([a, b])), { code: 'ATTEMPT_ASSIGNMENT_REQUIRED' });
  assert.throws(() => read(sheet([{ ...b, attemptId }])), { code: 'ATTEMPT_ASSIGNMENT_REQUIRED' });
  assert.equal(read(assigned).entries.get(a.entryId).attemptId, attemptId);
});

test('size, storage integrity, wire JSON and schema failures stay distinct', () => {
  const { read, attach } = submission();
  const malformed = Buffer.from('[');
  const oversized = attach(sheetType, Buffer.alloc(wireRecordLimit + 1));
  assert.throws(() => read({ ...oversized, sizeBytes: '1' }), { code: 'VENUE_ARTIFACT_SIZE_MISMATCH', status: 409 });
  assert.throws(() => read(oversized), { code: 'VENUE_SHEET_TOO_LARGE', status: 413 });
  assert.throws(() => read(attach(sheetType, malformed, digest('other'))), { code: 'STORAGE_FAULT', status: 503 });
  assert.throws(() => read(attach(sheetType, malformed)), { code: 'INVALID_VENUE_SHEET', status: 422 });
  assert.throws(() => read(attach(sheetType, Buffer.from('{}'))), { code: 'INVALID_RECORD', status: 422 });
});

test('a shared qualification original is verified once across sheets', () => {
  const { rows, read, attach, sheet } = submission();
  const original = attach('application/pdf', Buffer.from('filed scores'));
  const sheets = rows.map((row) =>
    sheet([{ ...row, qualification: { status: 'DNS', sourceDigest: original.digest } }]),
  );
  assert.equal(read(...sheets, original).entries.size, 2);
  const corrupt = attach('application/pdf', Buffer.from('bad scores'), original.digest);
  assert.throws(() => read(...sheets, corrupt), { code: 'STORAGE_FAULT', status: 503 });
});

test('the official XML original supplies both the reported total and the qualification source', () => {
  const { rows, read, attach, sheet, venue } = submission(true);
  const xml = Buffer.from(
    '<OdfBody CompetitionCode="MEET" DocumentCode="RESULT" DocumentType="DT_RESULT" Source="DESK" ResultStatus="OFFICIAL" FeedFlag="T" Version="12"><Competition>' +
      '<Result ResultType="POINTS" Result="597.2"><Competitor Type="A" Code="2"/></Result>' +
      '<Result ResultType="POINTS" Result="614.3"><Competitor Type="A" Code="1"/></Result>' +
      '</Competition></OdfBody>',
  );
  const original = attach('application/xml', xml);
  const qualification = {
    status: 'RANKED',
    sourceDigest: original.digest,
    totalX10: 6143,
    innerTens: null,
    seriesTotalsX10: null,
  };
  const scores = sheet([{ ...rows[0], qualification }, rows[1]]);
  assert.deepEqual(read(original, scores).externalResult, {
    version: '12',
    documentDigest: original.digest,
    profileDigest: digest(venue.external),
  });
  assert.throws(() => read(scores), { code: 'EXTERNAL_RESULT_ORIGINAL_REQUIRED' });
  const incorrect = sheet([{ ...rows[0], qualification: { ...qualification, totalX10: 6142 } }, rows[1]]);
  assert.throws(() => read(incorrect, original), { code: 'EXTERNAL_RESULT_VALUE_MISMATCH' });
});
