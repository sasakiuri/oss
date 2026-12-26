// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Node reads a registered Director database directly. Every query it runs there must prepare against the schema
// Director's migrations produce, as pinned in Director's own migration test (turbo.json lists the snapshot as an
// input of this package's tests).
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { BookStatusView } from '../src/client/book-status-view.mjs';
import {
  readBookStatusEdition,
  readCertifiedAttemptRegister,
  registerPublicationSource,
  directorQueries,
} from '../src/records/results/director-publication-source.mjs';

import { testDirectory } from './support/work-dir.mjs';

const snapshot = new URL(
  '../../saika-director/tests/unit/main/infrastructure/database/migrated-schema.txt',
  import.meta.url,
);

function migrate(db) {
  // The snapshot lists Director's schema objects ordered by type and name; create the tables before the rest.
  // SQLite creates its own sqlite_sequence table for AUTOINCREMENT.
  const statements = readFileSync(snapshot, 'utf8')
    .trimEnd()
    .split(/;\n\n/)
    .filter((sql) => !sql.startsWith('CREATE TABLE sqlite_sequence'));
  const kind = (/** @type {string} */ sql) => (/^CREATE TABLE/.test(sql) ? 0 : /^CREATE VIEW/.test(sql) ? 1 : 2);
  // File-backed fixtures should flush the schema once, before the reader opens its own connection.
  db.exec('BEGIN');
  for (const sql of statements.toSorted((a, b) => kind(a) - kind(b))) db.exec(sql.replace(/;$/, '') + ';');
  db.exec('COMMIT');
}

test("every Director query of the publication source prepares against Director's migrated schema", (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrate(db);
  assert.deepEqual(Object.keys(directorQueries).sort(), [
    'attemptRegister',
    'bookEdition',
    'certifiedContent',
    'championship',
    'edition',
    'scopeLinks',
  ]);
  for (const [name, sql] of Object.entries(directorQueries)) assert.doesNotThrow(() => db.prepare(sql), name);
});

// The subset of stored edition fields checked against Director's actual book generator.
const content = JSON.parse(
  readFileSync(
    new URL(
      '../../saika-director/tests/unit/main/modules/results-books/certified-individual-result.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const championshipId = content.championship.id;
const [event] = content.finalResults;
const [result] = event.results;
const attempt = {
  attemptId: randomUUID(),
  cellId: randomUUID(),
  eventId: event.eventId,
  participantId: result.participantId,
  resultId: result.resultId,
};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function certifiedBook(t, edition = content, sourceHash = hash(JSON.stringify(edition))) {
  const publicationId = randomUUID();
  const at = '2026-09-02T17:00:00Z';
  let db;
  t.after(() => db?.close());
  const path = join(testDirectory(t, 'book-source'), 'director.sqlite');
  db = new DatabaseSync(path);
  migrate(db);
  db.prepare("INSERT INTO championships(id,name,date,venue) VALUES(?,'Meet','2026-09-02','Range')").run(championshipId);
  db.prepare("INSERT INTO results_book_versions VALUES(?,?,1,?,?,'[]','[]','Registrar',?)").run(
    publicationId,
    championshipId,
    sourceHash,
    JSON.stringify(edition),
    at,
  );
  const pdf = Buffer.from('book proof');
  db.prepare(
    "INSERT INTO results_book_pdf_proofs(book_id,sha256,renderer_digest,pdf,official_name,statement,prepared_at,review_saved_at) VALUES(?,?,?,?,'Jury','Approved',?,?)",
  ).run(publicationId, hash(pdf), hash('renderer'), pdf, at, at);
  db.prepare(
    "INSERT INTO results_book_finalizations(id,book_id,source_hash,statement,official_name,finalized_at,pdf_sha256) VALUES(?,?,?,'Approved','Jury',?,?)",
  ).run(randomUUID(), publicationId, sourceHash, at, hash(pdf));
  const source = registerPublicationSource(path, championshipId);

  function read(attempts, scopeId = championshipId, corrupt = false) {
    const caseId = randomUUID(),
      evidenceId = randomUUID(),
      fileId = randomUUID();
    const bytes = Buffer.from(
      JSON.stringify({ format: 'saika-certified-attempts-v1', championshipId, publicationId, attempts }),
    );
    const sha256 = hash(bytes);
    db.prepare(
      "INSERT INTO target_examination_cases(id,issue_kind,occurred_at,summary,details,rule_references,opened_by,created_at) VALUES(?,'OTHER',?,'Register','Check','[]','Registrar',?)",
    ).run(caseId, at, at);
    db.prepare(
      "INSERT INTO target_examination_scope_links(id,case_id,scope_type,scope_id,linked_by,linked_at) VALUES(?,?,?,?,'Registrar',?)",
    ).run(randomUUID(), caseId, scopeId === championshipId ? 'COMPETITION' : 'EVENT', scopeId, at);
    db.prepare(
      "INSERT INTO target_examination_evidence(id,case_id,evidence_type,description,collected_by,collected_at,recorded_at) VALUES(?,?,'OTHER','Register','Registrar',?,?)",
    ).run(evidenceId, caseId, at, at);
    db.prepare('INSERT INTO evidence_files VALUES(?,?,?)').run(fileId, evidenceId, JSON.stringify({ sha256 }));
    db.prepare('INSERT OR IGNORE INTO evidence_file_contents VALUES(?,?)').run(
      sha256,
      corrupt ? Buffer.from('changed') : bytes,
    );
    return readCertifiedAttemptRegister(source, publicationId, { fileId, sha256 });
  }
  return {
    read,
    publicationId,
    status: () => readBookStatusEdition(source, publicationId),
    withdraw() {
      db.prepare("INSERT INTO results_book_withdrawals VALUES(?,'Jury','Review','Paper','Registrar',NULL,?)").run(
        publicationId,
        at,
      );
    },
  };
}

test('a filed attempt shows the certified individual total until the Director edition is withdrawn', (t) => {
  const book = certifiedBook(t);
  const registered = book.read([attempt], event.eventId).get(attempt.attemptId);
  assert.deepEqual(registered, { ...attempt, totalScore: 632.4 });
  const view = new BookStatusView(book.publicationId, undefined, registered);
  view.update(book.status());
  assert.deepEqual(view.snapshot().data.attempt, registered);
  book.withdraw();
  view.update(book.status());
  assert.deepEqual(view.snapshot().data.attempt, { ...attempt, totalScore: null });
});

test('the register binds distinct individual results only within the filed event or championship', (t) => {
  const other = {
    ...attempt,
    attemptId: randomUUID(),
    eventId: randomUUID(),
    cellId: randomUUID(),
    resultId: randomUUID(),
  };
  const team = { ...attempt, attemptId: randomUUID(), resultId: randomUUID() };
  const book = certifiedBook(t, {
    ...content,
    finalResults: [
      { ...event, results: [result, { ...result, resultId: team.resultId, subjectKind: 'MIXED_TEAM' }] },
      { eventId: other.eventId, results: [{ ...result, resultId: other.resultId, totalScore: 627.1 }] },
    ],
  });
  const both = book.read([attempt, other]);
  assert.deepEqual(
    [...both.values()],
    [
      { ...attempt, totalScore: 632.4 },
      { ...other, totalScore: 627.1 },
    ],
  );
  assert.throws(() => book.read([attempt], other.eventId), /one distinct individual/);
  assert.throws(() => book.read([team]), /one distinct individual/);
  assert.throws(() => book.read([attempt, { ...attempt, attemptId: randomUUID() }]), /one distinct individual/);
  assert.throws(() => book.read([attempt, { ...other, attemptId: attempt.attemptId }]), /one distinct individual/);
});

test('the reader rejects duplicate result rows and mismatched register or edition bytes', (t) => {
  const duplicate = certifiedBook(t, { ...content, finalResults: [{ ...event, results: [result, result] }] });
  assert.throws(() => duplicate.read([attempt]), /Duplicate individual result/);
  const missingProof = certifiedBook(t);
  assert.throws(() => missingProof.read([attempt], championshipId, true), /register cannot be verified/);
  const changed = certifiedBook(t, content, hash('other content'));
  assert.throws(() => changed.read([attempt]), /original content digest/);
});
