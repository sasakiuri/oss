// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { migrateLedger } from '../src/ledger/schema.mjs';
import { CaseEntries } from '../src/records/cases/case-entries.mjs';
import { CaseStore } from '../src/records/cases/case-store.mjs';
import { BlobStore } from '../src/records/evidence/blob-store.mjs';

function command(operation) {
  const example = structuredClone(fixtures.find((f) => f.operation === operation).value);
  return { ...example, commandId: randomUUID() };
}

function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  t.after(() => db.close());
  migrateLedger(db);
  const cases = new CaseStore(db);
  const blobs = new BlobStore(db);
  const receipt = command('RecordCaseReceipt');
  const { workspaceId: workspace } = receipt;
  const { caseId, scope } = receipt.payload;
  const clerk = { permission: 'case-clerk', principalId: randomUUID(), workspaceId: workspace, meetId: scope.meetId };
  const original = cases.receive(workspace, clerk, receipt.payload);
  const entries = new CaseEntries(db, { cases, blobs });
  function entry(operation) {
    const msg = command(operation);
    msg.payload.caseId = caseId;
    return msg;
  }
  function add(msg, principal = clerk) {
    return entries.append(workspace, principal, msg, Buffer.from(JSON.stringify(msg, null, 2)));
  }
  return { db, cases, blobs, receipt, workspace, caseId, scope, clerk, original, entries, entry, add };
}

test('retains the private filing, attributes the entry to the current clerk, and records withdrawal without closing the case', (t) => {
  const f = setup(t);
  const msg = f.entry('RecordPartySubmission');
  Object.assign(msg.payload, {
    submissionKind: 'WITHDRAWAL_REQUEST',
    expectedCaseRevision: '1',
    text: '撤回の申出',
    partyId: randomUUID(),
  });
  const ref = f.add(msg);
  assert.equal(ref.kind, 'ledger-outcomes');
  const outcome = f.entries.get(f.workspace, f.clerk, ref.id);
  assert.equal(outcome.state, 'RECEIVED_PENDING_REVIEW');
  assert.equal(outcome.revision, '2');
  assert.equal(outcome.relatedRefs[0].id, f.caseId);
  const stored = f.entries.content(f.workspace, f.clerk, outcome.recordDigest);
  const bytes = Buffer.concat(stored.chunks);
  assert.equal(stored.size, bytes.length);
  assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), outcome.recordDigest);
  assert.deepEqual(Buffer.from(canonicalizeWireJson(bytes)), bytes);
  const facts = JSON.parse(bytes);
  assert.equal(facts.partyId, msg.payload.partyId);
  assert.equal(facts.recordedByPrincipalId, f.clerk.principalId);
  assert.equal(facts.recordedByPersonId, null);
  assert.equal(facts.text, msg.payload.text);
  assert.equal(facts.enteredAt.endsWith('Z'), true);
  assert.deepEqual(facts.received, msg.payload.received);
  assert.deepEqual(
    Buffer.from(f.db.prepare('SELECT source_command FROM case_entries').get().source_command),
    Buffer.from(JSON.stringify(msg, null, 2)),
  );
  const revised = f.entries.getCase(f.workspace, f.clerk, f.caseId);
  assert.equal(revised.caseRevision, '2');
  assert.notEqual(revised.caseDigest, f.original.caseDigest);
  assert.equal(revised.lifecycle, 'OPEN');
  assert.equal(revised.admissibility, 'UNDECIDED');
  assert.equal(revised.decisionHeadId, null);
  assert.deepEqual(f.cases.get(f.workspace, f.clerk, f.caseId), f.original);
  assert.deepEqual(f.add({ ...msg, commandId: randomUUID() }), ref);
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision, '2');
  assert.throws(() => f.add({ ...msg, commandId: randomUUID(), payload: { ...msg.payload, text: 'Changed' } }), {
    code: 'CASE_REVISION_MISMATCH',
  });
  assert.throws(() => f.db.exec('DELETE FROM case_entries'), /Immutable/);
});

test('accepts only owned verified bytes for an external decision and keeps the claimed history separate from its recorder', (t) => {
  const f = setup(t);
  const bytes = Buffer.from('paper minutes');
  const doc = {
    uploadId: randomUUID(),
    expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    expectedSize: String(bytes.length),
    mediaType: 'text/plain',
    scope: f.scope,
  };
  f.clerk.personId = randomUUID();
  const msg = f.entry('RecordExternalDecisionEvidence');
  Object.assign(msg.payload, { claimedDeciders: [randomUUID()], documentDigest: doc.expectedDigest });
  const expiry = new Date(Date.now() + 3600000).toISOString();
  const other = randomUUID();
  const foreign = { ...doc, uploadId: randomUUID() };
  f.blobs.begin(f.workspace, other, foreign, expiry);
  f.blobs.put(f.workspace, other, foreign.uploadId, 0, bytes.length, bytes);
  f.blobs.complete(f.workspace, other, foreign);
  assert.throws(() => f.add(msg), { status: 404 });
  f.blobs.begin(f.workspace, f.clerk.principalId, doc, expiry);
  f.blobs.put(f.workspace, f.clerk.principalId, doc.uploadId, 0, bytes.length, bytes);
  assert.throws(() => f.add(msg), { status: 404 });
  f.blobs.complete(f.workspace, f.clerk.principalId, doc);
  const clock = { localTime: '2026-11-13T09:00', timeZone: 'Asia/Tokyo', offset: '+09:00:00' };
  const invalid = structuredClone(msg);
  invalid.payload.claimedDecisionTime.occurredSource = { ...clock, timeZone: 'America/New_York' };
  assert.throws(() => f.add(invalid), { status: 422, code: 'INVALID_RECORD' });
  msg.payload.claimedDecisionTime.occurredSource = clock;
  const ref = f.add(msg);
  const outcome = f.entries.get(f.workspace, f.clerk, ref.id);
  assert.equal(outcome.state, 'UNVERIFIED_EXTERNAL_FACT');
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).decisionHeadId, null);
  const data = JSON.parse(Buffer.concat(f.entries.content(f.workspace, f.clerk, outcome.recordDigest).chunks));
  assert.deepEqual(data.claimedDeciders, msg.payload.claimedDeciders);
  assert.deepEqual(data.claimedDecisionTime, msg.payload.claimedDecisionTime);
  assert.equal(data.recordedByPrincipalId, f.clerk.principalId);
  assert.equal(data.recordedByPersonId, f.clerk.personId);
  assert.equal(data.documentDigest, doc.expectedDigest);
});

test('isolates private records and pagination by owner, workspace, meet and role', (t) => {
  const f = setup(t);
  const msg = f.entry('RecordPartySubmission');
  msg.payload.expectedCaseRevision = '1';
  let outcome;
  const ids = [];
  for (let index = 1; index <= 12; index++) {
    msg.payload.text = 'Entry ' + index;
    msg.payload.expectedCaseRevision = String(index);
    const ref = f.add({ ...msg, commandId: randomUUID() });
    ids.push(ref.id);
    outcome = f.entries.get(f.workspace, f.clerk, ref.id);
    assert.equal(outcome.revision, String(index + 1));
  }
  ids.sort();
  assert.deepEqual(f.entries.list(f.workspace, f.clerk, ids[3], 2), ids.slice(4, 6));
  for (const principal of [
    { ...f.clerk, principalId: randomUUID() },
    { ...f.clerk, meetId: randomUUID() },
    { ...f.clerk, workspaceId: randomUUID() },
  ]) {
    assert.deepEqual(f.entries.list(principal.workspaceId, principal, null, 128), []);
    assert.throws(() => f.entries.get(principal.workspaceId, principal, outcome.resourceId), { status: 404 });
    assert.throws(() => f.entries.content(principal.workspaceId, principal, outcome.recordDigest), { status: 404 });
    assert.throws(() => f.entries.append(principal.workspaceId, principal, msg, Buffer.from('{}')), { status: 404 });
  }
  assert.throws(() => f.entries.list(f.workspace, { ...f.clerk, permission: 'evidence-submitter' }, null, 10), {
    status: 403,
  });
});

test('projects fresh procedural changes and private entries across reads and rollbacks', (t) => {
  const { db, workspace, caseId, original, entries, entry, add } = setup(t);
  const project = () => entries.project(workspace, original);
  db.exec('BEGIN; DROP TABLE procedure_case_changes');
  assert.deepEqual(project(), original);
  db.exec('ROLLBACK');

  const change = { caseRevision: '2', caseDigest: 'sha256:' + '2'.repeat(64) };
  db.prepare('INSERT INTO procedure_case_changes VALUES (?,?,2,?)').run(workspace, caseId, JSON.stringify(change));
  assert.deepEqual(project(), { ...original, ...change });
  const submission = entry('RecordPartySubmission');
  submission.payload.expectedCaseRevision = '2';
  db.exec('BEGIN IMMEDIATE');
  add(submission);
  assert.equal(project().caseRevision, '3');
  db.exec('ROLLBACK');
  assert.deepEqual(project(), { ...original, ...change });
});

test('participates in command rollback and supports read-only recovery of receipts created before entries existed', (t) => {
  const f = setup(t);
  const msg = f.entry('RecordPartySubmission');
  msg.payload.expectedCaseRevision = '1';
  f.db.exec('BEGIN IMMEDIATE');
  const ref = f.add(msg);
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision, '2');
  f.db.exec('ROLLBACK');
  assert.deepEqual(f.entries.getCase(f.workspace, f.clerk, f.caseId), f.original);
  assert.throws(() => f.entries.get(f.workspace, f.clerk, ref.id), { status: 404 });
  f.db.exec('DROP TABLE case_entries; PRAGMA query_only=ON');
  const old = new CaseEntries(f.db, { cases: f.cases, blobs: f.blobs, readOnly: true });
  assert.deepEqual(old.getCase(f.workspace, f.clerk, f.caseId), f.original);
  assert.deepEqual(old.list(f.workspace, f.clerk, null, 10), []);
  assert.throws(() => old.get(f.workspace, f.clerk, ref.id), { status: 404 });
  assert.throws(() => old.append(f.workspace, f.clerk, msg, Buffer.from('{}')), { code: 'READ_ONLY_MODE' });
});
