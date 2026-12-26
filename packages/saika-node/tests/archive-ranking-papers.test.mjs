// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { compareRankingPapers } from '../src/records/archive/archive-ranking-papers.mjs';

const scopeId = randomUUID(),
  documentDigest = 'sha256:' + 'a'.repeat(64);
const entry = () => ({
  entryId: randomUUID(),
  resultRevisionId: randomUUID(),
  rank: 1,
  reportedTotal: '144.0',
  sourceDigest: documentDigest,
});
const member = ({ entryId, resultRevisionId }) => ({ entryId, resultRevisionId });
function edition(rows) {
  return {
    assessment: { scopeId, publicationId: randomUUID(), issuedDocumentDigest: documentDigest },
    rows: new Map(rows.map((r) => [randomUUID(), r])),
  };
}
const paper = (edition, teams) =>
  Buffer.from(JSON.stringify({ scopeId, publicationId: edition.assessment.publicationId, documentDigest, teams }));

test('filed papers retain additions, removals and missing totals without changing or ranking them', () => {
  const a = entry(),
    b = entry(),
    c = entry();
  const old = edition([a, b]),
    current = edition([a, c]);
  const original = { teamId: 'old', rank: 2, totalX10: 1440, members: [member(b)] };
  const revised = { teamId: 'new', rank: null, totalX10: null, members: [member(c)] };
  const incomplete = { teamId: 'undecided', rank: null, totalX10: null, members: [] };
  const result = compareRankingPapers(old, current, [
    paper(old, [original, incomplete]),
    paper(current, [revised, incomplete]),
  ]);
  assert.deepEqual(result.individuals, [
    { entryId: b.entryId, before: b, after: null },
    { entryId: c.entryId, before: null, after: c },
  ]);
  assert.deepEqual(result.teams, [
    { teamId: 'old', before: original, after: null, affectedEntries: [b.entryId] },
    { teamId: 'new', before: null, after: revised, affectedEntries: [c.entryId] },
  ]);
  assert.deepEqual(new Set(result.incompleteTeams), new Set(['undecided', 'new']));
});
test('reordered credited members are unchanged and ambiguous sources are rejected', () => {
  const a = entry(),
    b = entry();
  const old = edition([a, b]),
    current = edition([a, b]);
  const team = { teamId: 'one', rank: 1, totalX10: 2880, members: [member(a), member(b)] };
  const compare = (rows, later) => compareRankingPapers(old, rows, [paper(old, [team]), paper(rows, [later])]);
  assert.deepEqual(compare(current, { ...team, members: [member(b), member(a)] }).teams, []);
  assert.throws(() => compare(edition([a, a]), team), /Duplicate individual entry/);
  assert.throws(() => compare(current, { ...team, members: [member(a), member(a)] }), /Duplicate member/);
});
