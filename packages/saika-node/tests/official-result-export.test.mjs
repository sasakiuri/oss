// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { readOfficialResult, registeredExport } from '../src/records/results/official-result-xml.mjs';

const competitors = ['A', 'B'].map((code) => ({ code, entryId: randomUUID() }));
const source = {
  format: 'ODF_2024_OFFICIAL_POINTS',
  competitionCode: 'MEET',
  documentCode: 'RESULT',
  source: 'DESK',
  feedFlag: 'T',
  competitors,
};
const roster = new Set(competitors.map(({ entryId }) => entryId));
const profile = registeredExport(source, roster);
const row = (code, total) =>
  `<Result ResultType="POINTS" Result="${total}"><Competitor Type="A" Code="${code}"/></Result>`;
const xml = (rows) =>
  Buffer.from(
    `<OdfBody CompetitionCode="MEET" DocumentCode="RESULT" DocumentType="DT_RESULT" Source="DESK" ResultStatus="OFFICIAL" FeedFlag="T" Version="12"><Competition>${rows}</Competition></OdfBody>`,
  );

test('an official document binds the printed results to registered identities irrespective of row order', () => {
  const original = xml(row('B', '15') + row('A', '0.0'));
  const result = readOfficialResult(original, profile);
  assert.deepEqual(result, {
    version: '12',
    documentDigest: 'sha256:' + createHash('sha256').update(original).digest('hex'),
    rows: [
      { entryId: competitors[1].entryId, reportedResult: '15' },
      { entryId: competitors[0].entryId, reportedResult: '0.0' },
    ],
  });
});

test('an empty file, a syntactically complete prefix and repeated identities cannot supply an edition', () => {
  for (const bytes of [Buffer.alloc(0), xml(row('A', '12')).subarray(0, -8)]) {
    assert.throws(() => readOfficialResult(bytes, profile), { code: 'INCOMPLETE_EXTERNAL_RESULT_XML' });
  }
  for (const rows of [row('A', '12'), row('A', '12') + row('A', '10'), row('X', '1') + row('B', '15')]) {
    assert.throws(() => readOfficialResult(xml(rows), profile), { code: 'EXTERNAL_RESULT_ROSTER_MISMATCH' });
  }
  assert.throws(() => registeredExport({ ...source, competitors: competitors.slice(0, 1) }, roster), {
    code: 'INVALID_EXTERNAL_RESULT_REGISTER',
  });
});
