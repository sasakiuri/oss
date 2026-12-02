// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { compareArchivedRules } from '../src/archive-rule-comparison.mjs';
import { qualificationStandings } from '../src/qualification-standings.mjs';

test('a comparison reads the issued ranks across chunk boundaries and leaves a tie requiring a decision unresolved', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE venue_result_members(workspace,submission,entry,version);
    CREATE TABLE venue_qualification_results(workspace,version,record);
    CREATE TABLE candidate_artifact_chunks(job,ordinal,bytes);`);
  const r = {
    workspace: randomUUID(),
    scope: randomUUID(),
    publication: randomUUID(),
    candidate: randomUUID(),
    edition: '1',
    job: randomUUID(),
  };
  const submission = randomUUID();
  const entries = [randomUUID(), randomUUID()];
  const hash = 'sha256:' + 'a'.repeat(64);
  const policy = {
    form: 'ADJUDICATED_INDIVIDUAL_QUALIFICATION_V1',
    scopeId: r.scope,
    ruleRef: {
      documentId: randomUUID(),
      applicabilityId: randomUUID(),
      documentDigest: hash,
      edition: '1',
      clause: '1',
      verification: 'TEXT_VERIFIED',
    },
    tieBreaks: ['INNER_TENS'],
    seriesCount: null,
    completeTie: 'SHARED_RANK',
  };
  const cut = {
    scopeId: r.scope,
    cutDigest: hash,
    purpose: 'FINAL_RESULTS',
    qualification: { policy, digest: hash },
    sources: [{ submissionId: submission, expectedEntries: '2' }],
  };
  for (const [i, entry] of entries.entries()) {
    db.prepare('INSERT INTO venue_result_members VALUES(?,?,?,?)').run(r.workspace, submission, entry, entry);
    db.prepare('INSERT INTO venue_qualification_results VALUES(?,?,?)').run(
      r.workspace,
      entry,
      JSON.stringify({ status: 'RANKED', totalX10: 1000, innerTens: i, seriesTotalsX10: null, sourceDigest: hash }),
    );
  }
  const published = Buffer.from([...qualificationStandings(db, r, cut)].join(''));
  const insert = db.prepare('INSERT INTO candidate_artifact_chunks VALUES(?,?,?)');
  for (let i = 0; i < published.length; i += 11) insert.run(r.job, i / 11, published.subarray(i, i + 11));
  db.exec('PRAGMA query_only=ON');
  const artifact = { digest: hash, rendererDigest: 'sha256:' + 'b'.repeat(64) };
  const compare = (overrides) =>
    compareArchivedRules(db, r, cut, artifact, Buffer.from(JSON.stringify({ ...policy, ...overrides })));
  const same = compare({});
  assert.deepEqual(same.changes, []);
  const shared = compare({ tieBreaks: [] });
  assert.deepEqual(shared.changes, [
    {
      entryId: entries[0],
      submissionId: submission,
      resultRevisionId: entries[0],
      sourceDigest: hash,
      issuedRank: 2,
      comparisonRank: 1,
    },
  ]);
  assert.notEqual(shared.comparisonInputDigest, same.comparisonInputDigest);
  assert.deepEqual(compare({ tieBreaks: [] }), shared);
  const unresolved = compare({ tieBreaks: [], completeTie: 'REQUIRE_DECISION' });
  assert.equal(unresolved.state, 'UNRESOLVED');
  assert.equal(unresolved.reason, 'QUALIFICATION_TIE_DECISION_REQUIRED');
  assert.equal(unresolved.changes, undefined);
  assert.throws(() => compare({ scopeId: randomUUID() }), /policy scope/);
});
