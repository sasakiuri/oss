// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { compareArchivedRules } from '../src/archive-rule-comparison.mjs';
import { qualificationStandings } from '../src/qualification-standings.mjs';
import { venueBulletin } from '../src/venue-bulletin.mjs';

function qualificationReport(t) {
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
  return { db, r, submission, entries, hash, policy, cut, published };
}

test('an independent result copy identifies the printed edition, source references and unavailable originals', (t) => {
  const { r, hash, published } = qualificationReport(t);
  const root = process.env.SAIKA_TEST_WORKDIR || process.env.TMPDIR || process.cwd();
  const dir = mkdtempSync(join(root, 'result-copy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const report = join(dir, 'issued.html');
  writeFileSync(report, published);
  const paper = join(dir, 'independent-copy');
  writeFileSync(paper, 'Separate paper register');
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const inspect = (...args) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../src/archive.mjs', import.meta.url)), 'inspect-result', report, ...args],
      { encoding: 'utf8' },
    );
  const inspected = inspect('--paper', paper, '--document-sha256', sha(published));
  assert.equal(inspected.status, 0, inspected.stderr);
  const inventory = JSON.parse(inspected.stdout);
  assert.equal(inventory.state, 'PARTIAL_EVIDENCE');
  assert.equal(inventory.publicationId, r.publication);
  assert.equal(inventory.edition, '1');
  assert.equal(inventory.rulings, 'NOT_AVAILABLE_FROM_RESULT');
  assert.deepEqual(inventory.missingSourceDigests, [hash]);
  assert.equal(inventory.entries.length, 2);
  assert.equal(inventory.entries[0].reportedTotal, '100.0');
  assert.equal(inventory.papers[0].matchesReferencedSource, false);
  assert.equal(inspect('--document-sha256', '0'.repeat(64)).status, 1);
  writeFileSync(report, Buffer.from(published.toString().replaceAll(hash, 'sha256:' + sha('Separate paper register'))));
  const matched = inspect('--paper', paper);
  assert.equal(matched.status, 0, matched.stderr);
  assert.deepEqual(JSON.parse(matched.stdout).missingSourceDigests, []);
  assert.equal(JSON.parse(matched.stdout).state, 'PARTIAL_EVIDENCE');
  writeFileSync(report, published.subarray(0, published.length - 35));
  assert.equal(inspect().status, 1);
  const header = venueBulletin(null, r, { scopeId: r.scope }).next().value;
  const bulletin = header + '<section>' + '印刷記録'.repeat(20000) + '</section></html>';
  writeFileSync(report, bulletin);
  const result = inspect('--paper', paper, '--document-sha256', sha(bulletin));
  assert.equal(result.status, 0, result.stderr);
  const reference = JSON.parse(result.stdout);
  assert.equal(reference.form, 'VENUE_REPORTED_INFORMATION');
  assert.equal(reference.entries, null);
  assert.equal(reference.missingSourceDigests, null);
  assert.equal(reference.independentDocumentDigestMatched, true);
});

test('a recovered venue return exposes the written entries with original digests and no finding about issuance', (t) => {
  const root = process.env.SAIKA_TEST_WORKDIR || process.env.TMPDIR || process.cwd();
  const dir = mkdtempSync(join(root, 'office-return-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const paper = join(dir, 'original.txt'),
    file = join(dir, 'return.json');
  const sha = (value) => createHash('sha256').update(value).digest('hex');
  const source = 'Manually filed entry register.';
  writeFileSync(paper, source);
  const sheet = {
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    scopeId: randomUUID(),
    venueId: randomUUID(),
    sourceEpoch: randomUUID(),
    submissionId: randomUUID(),
    previousSubmissionId: null,
    sourceRevision: '1',
    registerDigest: 'sha256:' + '1'.repeat(64),
    entries: [
      {
        entryId: randomUUID(),
        resultRevisionId: randomUUID(),
        reportedResult: 'Recorded on the original',
        qualification: {
          status: 'RANKED',
          totalX10: 0,
          innerTens: null,
          seriesTotalsX10: null,
          sourceDigest: 'sha256:' + sha(source),
        },
      },
      { entryId: randomUUID(), resultRevisionId: randomUUID(), reportedResult: 'Not yet transcribed' },
    ],
  };
  const bytes = JSON.stringify(sheet);
  writeFileSync(file, bytes);
  const inspect = (...args) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../src/archive.mjs', import.meta.url)), 'inspect-return', file, ...args],
      { encoding: 'utf8' },
    );
  const check = inspect('--document-sha256', sha(bytes), '--paper', paper);
  assert.equal(check.status, 0, check.stderr);
  const recovered = JSON.parse(check.stdout);
  assert.equal(recovered.state, 'PARTIAL_EVIDENCE');
  assert.equal(recovered.submissionId, sheet.submissionId);
  assert.deepEqual(recovered.entries, sheet.entries);
  assert.equal(recovered.filingStatus, 'UNCONFIRMED');
  assert.deepEqual(recovered.entriesWithoutSourceDigest, [sheet.entries[1].entryId]);
  assert.equal(recovered.rulings, 'NOT_AVAILABLE_FROM_RETURN');
  assert.equal(recovered.applicationHistory, 'NOT_AVAILABLE_FROM_RETURN');
  assert.equal(recovered.commandHistory, 'NOT_AVAILABLE_FROM_RETURN');
  assert.equal(recovered.publicationStatus, 'UNCONFIRMED');
  assert.equal(recovered.papers[0].matchesReferencedSource, true);
  assert.deepEqual(recovered.missingSourceDigests, []);
  writeFileSync(paper, source + ' Altered.');
  const changed = JSON.parse(inspect('--paper', paper).stdout);
  assert.equal(changed.papers[0].matchesReferencedSource, false);
  assert.deepEqual(changed.missingSourceDigests, ['sha256:' + sha(source)]);
  assert.equal(inspect('--document-sha256', '0'.repeat(64)).status, 1);
  sheet.entries[1].entryId = sheet.entries[0].entryId;
  writeFileSync(file, JSON.stringify(sheet));
  assert.equal(inspect().status, 1);
});

test('a comparison reads the issued ranks across chunk boundaries and leaves a tie requiring a decision unresolved', (t) => {
  const { db, r, submission, entries, hash, policy, cut, published } = qualificationReport(t);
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
