// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { CaseStore } from '../src/records/cases/case-store.mjs';
import { ReceiptCoverage } from '../src/records/office/receipt-coverage.mjs';
import { readCommand } from '../src/wire.mjs';

const template = fixtures.find(({ operation }) => operation === 'RecordCaseReceipt').value;

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new CaseStore(db);
  const command = structuredClone(template);
  const { payload, workspaceId } = command;
  const clerk = { principalId: randomUUID(), permission: 'case-clerk', workspaceId, meetId: payload.scope.meetId };
  return { store, db, clerk, command, payload, workspaceId };
}

test('keeps the original private filing and its separate times without admitting it', (t) => {
  const { store, db, clerk, command, payload, workspaceId } = setup(t);
  const historic = '2025-07-10T12:00:00Z';
  Object.assign(payload, {
    reporterDescription: 'Original signed statement',
    representation: { representativeRef: randomUUID(), relationship: 'Appointed representative' },
    incidentTime: { ...payload.receiptEvidence, occurredAt: null, basis: 'UNKNOWN' },
    reportedTime: { ...payload.receiptEvidence, occurredAt: historic },
    synchronizedAt: null,
    sourceReceiptNumber: 'R 025',
    facts: 'Original text e\u0301',
    evidenceRefs: [{ digest: 'sha256:' + '0'.repeat(64), kind: 'DOCUMENT' }],
  });
  const originalBytes = Buffer.from(JSON.stringify(command, null, 2));
  readCommand(originalBytes);
  clerk.personId = randomUUID();
  const record = store.receive(workspaceId, clerk, payload, originalBytes);
  assert.deepEqual(
    Buffer.from(db.prepare('SELECT source_command FROM case_receipts').get().source_command),
    originalBytes,
  );
  const { receiptEvidence, ...otherFacts } = payload;
  assert.deepEqual(record.received, receiptEvidence);
  for (const [key, value] of Object.entries(otherFacts)) assert.deepEqual(record[key], value);
  assert.equal(record.enteredByPrincipalId, clerk.principalId);
  assert.equal(record.enteredByPersonId, clerk.personId);
  assert.notEqual(record.enteredByPersonId, record.receivedByPersonId);
  assert.notEqual(record.enteredAt, historic);
  assert.match(record.receiptNumber, /^[0-9a-f-]{36}$/);
  assert.match(record.caseDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(record.admissibility, 'UNDECIDED');
  assert.equal(record.lifecycle, 'OPEN');
  assert.equal(record.decisionHeadId, null);
  assert.equal(record.caseRevision, '1');
  assert.deepEqual(store.get(workspaceId, clerk, payload.caseId), record);
});

test('preserves anonymous reports with unknown times and no requested remedy', (t) => {
  const { store, clerk, payload, workspaceId } = setup(t);
  Object.assign(payload, {
    caseKind: 'SAFEGUARDING_REFERRAL',
    reportedByRef: null,
    requestedRelief: null,
    language: null,
    medium: 'ORAL',
    reportedTime: null,
    receivedByPersonId: null,
  });
  const record = store.receive(workspaceId, clerk, payload);
  assert.equal(record.admissibility, 'UNDECIDED');
  assert.equal(record.reportedByRef, null);
  assert.equal(record.incidentTime, null);
  assert.equal(record.reportedTime, null);
});

test('isolates workspaces, meets, clerks and capabilities for both reads and writes', (t) => {
  const { store, clerk, payload, workspaceId } = setup(t);
  store.receive(workspaceId, clerk, payload);
  const otherClerk = { ...clerk, principalId: randomUUID() };
  const otherMeet = { ...clerk, meetId: randomUUID() };
  for (const wrongPrincipal of [otherClerk, otherMeet]) {
    assert.throws(() => store.get(workspaceId, wrongPrincipal, payload.caseId), { status: 404 });
    assert.deepEqual(store.list(workspaceId, wrongPrincipal, null, 1), []);
  }
  assert.throws(() => store.receive(workspaceId, otherClerk, payload), { status: 404 });
  assert.throws(() => store.receive(workspaceId, otherMeet, payload), { status: 403 });
  const otherWorkspace = randomUUID();
  const elsewhere = { ...clerk, workspaceId: otherWorkspace };
  assert.throws(() => store.get(otherWorkspace, elsewhere, payload.caseId), { status: 404 });
  assert.throws(() => store.receive(workspaceId, elsewhere, payload), { status: 403 });
  const observer = { ...clerk, permission: 'evidence-submitter' };
  assert.throws(() => store.receive(workspaceId, observer, payload), { status: 403 });
  assert.throws(() => store.list(workspaceId, observer, null, 2), { status: 403 });
  assert.throws(() => store.get(workspaceId, observer, payload.caseId), { status: 403 });
});

test('recognizes reordered duplicate facts, quarantines conflicting originals once and keeps both filings when only the incident is the same', (t) => {
  const { store, db, clerk, payload, workspaceId } = setup(t);
  const first = store.receive(workspaceId, clerk, payload);
  assert.deepEqual(store.receive(workspaceId, clerk, Object.fromEntries(Object.entries(payload).reverse())), first);
  const conflicting = { ...payload, facts: 'Other facts' };
  for (let i = 0; i < 2; i++) {
    assert.throws(() => store.receive(workspaceId, clerk, conflicting), { status: 409, commitState: true });
  }
  assert.deepEqual(
    db
      .prepare('SELECT incoming_receipt FROM case_receipt_conflicts')
      .all()
      .map((row) => JSON.parse(row.incoming_receipt)),
    [conflicting],
  );
  const second = store.receive(workspaceId, clerk, { ...payload, caseId: randomUUID(), reportedByRef: randomUUID() });
  assert.notEqual(first.receiptNumber, second.receiptNumber);
  const ordered = [first.caseId, second.caseId].sort();
  assert.deepEqual(store.list(workspaceId, clerk, null, 1), [ordered[0]]);
  assert.deepEqual(store.list(workspaceId, clerk, ordered[0], 1), [ordered[1]]);
  assert.deepEqual(store.get(workspaceId, clerk, payload.caseId), first);
  assert.throws(() => db.exec('DELETE FROM case_receipts'), /Immutable/);
  assert.throws(() => db.exec("UPDATE case_receipts SET record='{}'"), /Immutable/);
});

test('participates in the outer command transaction and reads the original in recovery', (t) => {
  const { store, db, clerk, payload, workspaceId } = setup(t);
  db.exec('BEGIN IMMEDIATE');
  store.receive(workspaceId, clerk, payload);
  db.exec('ROLLBACK');
  assert.throws(() => store.get(workspaceId, clerk, payload.caseId), { status: 404 });
  const original = store.receive(workspaceId, clerk, payload);
  db.exec('PRAGMA query_only=ON');
  const recovery = new CaseStore(db, { readOnly: true });
  assert.deepEqual(recovery.get(workspaceId, clerk, payload.caseId), original);
  assert.throws(() => recovery.receive(workspaceId, clerk, { ...payload, caseId: randomUUID() }), /readonly/i);
});

test('reads a legacy account-only receipt without changing its stored bytes or attributing it to a person', (t) => {
  const { store, db, clerk, payload, workspaceId } = setup(t);
  const fresh = store.receive(workspaceId, clerk, payload);
  assert.equal(fresh.enteredByPersonId, null);
  const { enteredByPrincipalId, ...legacy } = fresh;
  legacy.enteredByPersonId = enteredByPrincipalId;
  const original = db.prepare('SELECT receipt_digest FROM case_receipts').get();
  legacy.caseDigest =
    'sha256:' +
    createHash('sha256')
      .update(
        canonicalizeWireJson(
          Buffer.from(
            JSON.stringify({
              receiptDigest: original.receipt_digest,
              receiptNumber: legacy.receiptNumber,
              enteredAt: legacy.enteredAt,
              enteredByPersonId: legacy.enteredByPersonId,
            }),
          ),
        ),
      )
      .digest('hex');
  const bytes = JSON.stringify(legacy);
  const expected = { ...fresh, caseDigest: legacy.caseDigest };
  const older = setup(t);
  older.db
    .prepare('INSERT INTO case_receipts (workspace,case_id,meet_id,owner,receipt_digest,record) VALUES (?,?,?,?,?,?)')
    .run(workspaceId, payload.caseId, clerk.meetId, clerk.principalId, original.receipt_digest, bytes);
  const linkedNow = { ...clerk, personId: randomUUID() };
  assert.deepEqual(older.store.get(workspaceId, linkedNow, payload.caseId), expected);
  assert.deepEqual(older.store.receive(workspaceId, linkedNow, payload), expected);
  assert.equal(older.db.prepare('SELECT record FROM case_receipts').get().record, bytes);
  assert.throws(() => older.store.get(workspaceId, { ...linkedNow, principalId: randomUUID() }, payload.caseId), {
    status: 404,
  });
});

test('withholds elapsed time across a clock change observed by another clerk on the ledger', (t) => {
  const { store, db, clerk, payload, workspaceId } = setup(t);
  new ReceiptCoverage(db, { blobs: null, config: { mode: 'ACTIVE' } });
  const other = { ...clerk, principalId: randomUUID() };
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const file = (operator) => store.receive(workspaceId, operator, { ...payload, caseId: randomUUID() }).caseId;
  const first = file(clerk);
  t.mock.timers.setTime(now + 900000);
  const intermediate = file(other);
  t.mock.timers.setTime(now);
  const last = file(clerk);
  const interval = store.recordingInterval(workspaceId, clerk, first, last, '1000');
  assert.equal(interval.state, 'WALL_CLOCK_REVIEW_REQUIRED');
  assert.equal(interval.elapsedNs, null);
  assert.equal(JSON.stringify(interval).includes(intermediate), false);
  assert.throws(() => store.recordingClock(workspaceId, clerk, intermediate), { code: 'NOT_FOUND' });
});
