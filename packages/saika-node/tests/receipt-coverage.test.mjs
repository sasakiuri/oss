// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { NodeStore } from '../src/app/node-store.mjs';
import { createLedgerSection, migrateLedger } from '../src/ledger/schema.mjs';
import { authorityPayloadDigest as digest, receiptScopeKey } from '../src/procedure-validation.mjs';
import { CaseStore } from '../src/records/cases/case-store.mjs';
import { coverageReviewPage, ReceiptCoverage } from '../src/records/office/receipt-coverage.mjs';

import { workDirectory } from './support/work-dir.mjs';

test('checks registered receipt desks, preserves unknown channels and invalidates an electronic cut after a late filing', (t) => {
  const dir = workDirectory('coverage');
  const id = randomUUID,
    workspaceId = id(),
    meetId = id(),
    nodeId = id(),
    ownerEpoch = id();
  const scope = { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const local = { deskId: nodeId, storeEpoch: ownerEpoch, channel: 'Office', source: 'LOCAL' };
  const paper = { deskId: id(), storeEpoch: id(), channel: 'Paper annex', source: 'PAPER' };
  const scopeId = id();
  const roster = { scopeId, scope, desks: [local, paper] };
  const config = {
    workspaceId,
    meetId,
    nodeId,
    ownerEpoch,
    receiptDeskRegisters: [roster],
    profileId: id(),
    database: join(dir, 'ledger.sqlite'),
    mode: 'ACTIVE',
    blobQuotaBytes: 500000,
    uploadLifetimeMs: 600000,
  };
  let store = new NodeStore(config);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const registrar = {
    workspaceId,
    meetId,
    principalId: id(),
    permission: 'authority-registrar',
    authorityApprovals: [],
  };
  const clerk = { workspaceId, meetId, principalId: id(), permission: 'case-clerk' };
  const preparer = {
    workspaceId,
    meetId,
    principalId: id(),
    permission: 'candidate-preparer',
    scopeId,
    scopeDigest: receiptScopeKey(scope),
  };
  const candidateInput = (expectedId) => store.coverage.candidateInput(preparer, scopeId, expectedId);
  assert.deepEqual(candidateInput(), { scopeId, coverageId: null, dependency: null, blockers: ['NO_CONFIRMATION'] });
  assert.throws(() => store.coverage.candidateInput(preparer, id()), { code: 'NOT_FOUND' });
  assert.throws(() => store.coverage.candidateInput({ ...preparer, scopeDigest: digest({}) }, scopeId), {
    code: 'NOT_FOUND',
  });
  assert.throws(() => store.coverage.candidateInput(registrar, scopeId), { code: 'NOT_FOUND' });
  const command = (operation, targetId, payload) => ({
    schemaVersion: '3.0',
    workspaceId,
    commandId: id(),
    operation,
    targetId,
    payload,
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  });
  const issue = (cmd, actor = registrar) => store.submit(actor, Buffer.from(JSON.stringify(cmd)));
  const bytes = Buffer.from('Synthetic signed intake register: one late oral filing.');
  const proof = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const refs = [{ kind: 'DOCUMENT', digest: proof }],
    authorityId = id();
  const upload = {
    uploadId: id(),
    expectedDigest: proof,
    expectedSize: String(bytes.length),
    mediaType: 'text/plain',
    scope,
  };
  store.blobs.begin(workspaceId, registrar.principalId, upload, new Date(Date.now() + 600000).toISOString());
  store.blobs.put(workspaceId, registrar.principalId, upload.uploadId, 0, bytes.length, bytes);
  store.blobs.complete(workspaceId, registrar.principalId, upload);
  const past = new Date(Date.now() - 60000).toISOString(),
    future = new Date(Date.now() + 60000).toISOString();
  function approve(cmd, terms = {}) {
    registrar.authorityApprovals.push({
      workspaceId,
      meetId,
      principalId: registrar.principalId,
      operation: cmd.operation,
      payloadDigest: digest(cmd.payload),
      validFrom: past,
      validUntil: future,
      authorityId,
      verifiedByPersonId: id(),
      verificationMethod: 'Independent check of office records',
      evidenceRefs: refs,
      ...terms,
    });
    return cmd;
  }
  const base = (op) => structuredClone(fixtures.find((x) => x.operation === op).value.payload);
  const official = base('RegisterOfficialAppointment').appointment;
  Object.assign(official, {
    appointmentId: id(),
    personId: id(),
    generation: '0',
    scope,
    role: 'CLERK',
    validFrom: past,
    validUntil: future,
    appointingAuthorityId: authorityId,
    instrumentRefs: refs,
    eligibleFunctions: ['ConfirmReceiptCoverage'],
  });
  official.basis[0].documentDigest = proof;
  issue(
    approve(command('RegisterOfficialAppointment', official.appointmentId, { appointment: official }), {
      qualificationEvidenceRefs: refs,
      compatibilityEvidenceRefs: refs,
    }),
  );
  const cut = (desk, through) => ({
    deskId: desk.deskId,
    storeEpoch: desk.storeEpoch,
    through,
    paperRegisterDigest: desk === paper ? proof : null,
    confirmedByAppointmentId: official.appointmentId,
  });
  let paperEntries = [{ sourceReceiptNumber: 'ANNEX-01', caseId: null }];
  const closure = (c) => ({
    deskId: c.deskId,
    appointmentId: official.appointmentId,
    personId: official.personId,
    generation: '0',
    closedAt: new Date().toISOString(),
    evidenceRefs: refs,
    ...(c.paperRegisterDigest && { paperReceipts: paperEntries }),
  });
  function confirm(deskCuts, unknownChannels, attestations = deskCuts.map(closure), register = roster) {
    const facts = { coverageId: id(), scope: register.scope, deskCuts, unknownChannels };
    return approve(
      command('ConfirmReceiptCoverage', facts.coverageId, { coverage: { ...facts, coverageDigest: digest(facts) } }),
      { deskRegisterDigest: digest(register), deskAttestations: attestations },
    );
  }
  const invalidSigner = closure(cut(local, '0'));
  assert.throws(() => issue(confirm([cut(local, '0')], [paper.channel], [{ ...invalidSigner, personId: id() }])), {
    code: 'DESK_CONFIRMATION_MANDATE_REQUIRED',
  });
  assert.throws(
    () => issue(confirm([cut(local, '0')], [paper.channel], [{ ...invalidSigner, closedAt: '2000-01-01T00:00:00Z' }])),
    { code: 'HISTORICAL_AUTHORITY_UNCONFIRMED' },
  );
  assert.throws(() => issue(confirm([{ ...cut(local, '0'), storeEpoch: id() }], [paper.channel], [invalidSigner])), {
    code: 'UNREGISTERED_RECEIPT_CUT',
  });
  const partial = confirm([cut(local, '0')], [paper.channel]);
  assert.equal(issue(partial).resultRef.id, partial.targetId);
  assert.deepEqual(store.coverage.get(registrar, partial.targetId), partial.payload.coverage);
  assert.deepEqual(store.coverage.review(registrar, partial.targetId).unknownChannels, [paper.channel]);
  assert.throws(() => issue(confirm([cut(local, '0')], [])), { code: 'UNACCOUNTED_RECEIVING_DESK' });
  assert.throws(() => issue(confirm([cut(local, '1')], [paper.channel])), { code: 'RECEIPT_CUT_UNVERIFIED' });
  assert.throws(() => issue(confirm([cut(local, '0'), cut(paper, '1')], [], [])), {
    code: 'DESK_ATTESTATION_REQUIRED',
  });
  const alibi = { ...cut(paper, '1'), paperRegisterDigest: null };
  assert.throws(() => issue(confirm([cut(local, '0'), alibi], [])), { code: 'PAPER_REGISTER_REQUIRED' });
  // Two independently enrolled registrars consult the same office before an original is transcribed.
  const colleague = { ...registrar, principalId: id(), authorityApprovals: [] };
  const secondUpload = { ...upload, uploadId: id() };
  store.blobs.begin(workspaceId, colleague.principalId, secondUpload, future);
  store.blobs.put(workspaceId, colleague.principalId, secondUpload.uploadId, 0, bytes.length, bytes);
  store.blobs.complete(workspaceId, colleague.principalId, secondUpload);
  function issueFromColleague(cmd) {
    colleague.authorityApprovals.push({ ...registrar.authorityApprovals.at(-1), principalId: colleague.principalId });
    return issue(cmd, colleague);
  }
  paperEntries = [];
  const closed = new Date(Date.now() - 5000).toISOString().slice(0, -1);
  const signedAt = (cuts, fraction) => cuts.map((c) => ({ ...closure(c), closedAt: closed + fraction + 'Z' }));
  const zero = [cut(local, '0'), cut(paper, '0')];
  const clear = confirm(zero, [], signedAt(zero, '1'));
  issue(clear);
  assert.deepEqual(candidateInput(clear.targetId), {
    scopeId,
    coverageId: clear.targetId,
    blockers: [],
    dependency: {
      kind: 'CASE_COVERAGE',
      id: clear.targetId,
      digest: clear.payload.coverage.coverageDigest,
      revision: '2',
    },
  });
  paperEntries = [{ sourceReceiptNumber: 'ANNEX-01', caseId: null }];
  const pendingCuts = [cut(local, '0'), cut(paper, '1')];
  const pending = confirm(pendingCuts, [paper.channel], signedAt(pendingCuts, '3'));
  issueFromColleague(pending);
  assert.deepEqual(candidateInput(clear.targetId), {
    scopeId,
    coverageId: pending.targetId,
    dependency: null,
    blockers: ['COVERAGE_CHANGED', 'UNKNOWN_CHANNELS', 'PAPER_OUTSTANDING'],
  });
  assert.equal(candidateInput(pending.targetId).dependency, null);
  store.close();
  // Simulate the previous format, which stored these exact confirmations without the scope index.
  const previous = new DatabaseSync(config.database);
  previous.exec('DROP TABLE receipt_coverage_scopes; PRAGMA user_version=1');
  previous.close();
  store = new NodeStore(config);
  assert.deepEqual(
    store.coverage.review(registrar, clear.targetId).desks.map((d) => d.state),
    ['MATCHED', 'CHANGED'],
  );
  assert.throws(() => store.coverage.get(registrar, pending.targetId), { code: 'NOT_FOUND' });
  paperEntries = [];
  assert.throws(() => issue(confirm([cut(local, '0'), cut(paper, '1')], [])), { code: 'PAPER_RECEIPTS_OUTSTANDING' });
  assert.throws(() => issue(confirm([cut(local, '0'), cut(paper, '0')], [])), { code: 'PAPER_CONFIRMATION_OUTDATED' });
  const stale = [cut(local, '0'), cut(paper, '1')];
  const oldSignatures = stale.map((c) => ({ ...closure(c), closedAt: past }));
  assert.throws(() => issue(confirm(stale, [], oldSignatures)), { code: 'PAPER_CONFIRMATION_OUTDATED' });
  assert.throws(() => issue(confirm(stale, [], signedAt(stale, '2'))), { code: 'PAPER_CONFIRMATION_OUTDATED' });
  store.close();
  const localOnly = { scope, desks: [local] };
  const otherRoster = { ...localOnly, scope: { ...scope, coverage: 'EVENTS', eventIds: [id()] } };
  store = new NodeStore({ ...config, receiptDeskRegisters: [localOnly, otherRoster] });
  const electronic = [cut(local, '0')];
  issue(confirm(electronic, [], electronic.map(closure), otherRoster));
  assert.throws(() => issue(confirm(electronic, [], electronic.map(closure), localOnly)), {
    code: 'PAPER_RECEIPTS_OUTSTANDING',
  });
  issue(confirm(electronic, [paper.channel], electronic.map(closure), localOnly));
  store.close();
  store = new NodeStore(config);
  paperEntries = [{ sourceReceiptNumber: 'ANNEX-01', caseId: null }];
  const filing = {
    ...base('RecordCaseReceipt'),
    caseId: id(),
    scope,
    medium: 'ORAL',
    facts: 'A report arrived before the paper desk closed.',
    sourceReceiptNumber: 'ANNEX-01',
  };
  const first = command('RecordCaseReceipt', filing.caseId, filing);
  issue(first, clerk);
  issue({ ...first, commandId: id() }, clerk);
  assert.equal(
    store.coverage.review(registrar, partial.targetId).desks.find((r) => r.deskId === nodeId).state,
    'CHANGED',
  );
  assert.throws(() => issue(confirm([cut(local, '1'), cut(paper, '1')], [])), { code: 'PAPER_RECEIPTS_OUTSTANDING' });
  paperEntries = [{ sourceReceiptNumber: 'ANOTHER-SERIAL', caseId: filing.caseId }];
  assert.throws(() => issue(confirm([cut(local, '1'), cut(paper, '1')], [])), { code: 'PAPER_RECEIPT_NOT_RECONCILED' });
  paperEntries = [{ sourceReceiptNumber: null, caseId: filing.caseId }];
  assert.throws(() => issue(confirm([cut(local, '1'), cut(paper, '1')], [])), { code: 'PAPER_RECEIPT_NOT_RECONCILED' });
  paperEntries = [{ sourceReceiptNumber: 'ANNEX-01', caseId: filing.caseId }];
  const reviewed = confirm([cut(local, '1'), cut(paper, '1')], []);
  assert.equal(issue(reviewed).resultRef.id, reviewed.targetId);
  assert.equal(issue(reviewed).replayed, true);
  assert.throws(() => store.coverage.get({ ...registrar, principalId: id() }, reviewed.targetId), {
    code: 'NOT_FOUND',
  });
  store.close();
  store = new NodeStore(config);
  assert.deepEqual(store.coverage.get(registrar, reviewed.targetId), reviewed.payload.coverage);
  assert.deepEqual(
    store.coverage.review(registrar, reviewed.targetId).desks.map((r) => r.state),
    ['MATCHED', 'PAPER_ATTESTED'],
  );
  const read = store.entries.getCase(workspaceId, clerk, filing.caseId);
  assert.equal(read.admissibility, 'UNDECIDED');
  assert.equal(candidateInput(reviewed.targetId).dependency.digest, reviewed.payload.coverage.coverageDigest);
  const later = { ...filing, caseId: id(), sourceReceiptNumber: 'ANNEX-02' };
  issue(command('RecordCaseReceipt', later.caseId, later), clerk);
  assert.deepEqual(candidateInput(reviewed.targetId).blockers, ['DESK_CHANGED']);
  assert.equal(candidateInput(reviewed.targetId).dependency, null);
  store.db.exec('BEGIN IMMEDIATE');
  assert.deepEqual(candidateInput(reviewed.targetId).blockers, ['DESK_CHANGED']);
  assert.equal(store.db.isTransaction, true);
  store.db.exec('ROLLBACK');
  store.close();
  store = new NodeStore({ ...config, mode: 'RECOVERY' });
  assert.equal(store.coverage.review(registrar, reviewed.targetId).mode, 'RECOVERY');
  assert.throws(() => candidateInput(reviewed.targetId), { code: 'RECEIPT_COVERAGE_UNAVAILABLE' });
  assert.deepEqual(store.supportedCommands(registrar), []);

  store.close();
  store = new NodeStore({ ...config, receiptDeskRegisters: [otherRoster] });
  const localCut = [cut(local, '2')];
  const signed = confirm(localCut, [], localCut.map(closure), otherRoster);
  issue(signed);
  const otherEvent = { ...otherRoster.scope, eventIds: [id()] };
  for (const [incomingScope, expected] of [
    [otherEvent, 'SCOPE_UNCHANGED'],
    [otherRoster.scope, 'CHANGED'],
  ]) {
    const item = { ...filing, caseId: id(), sourceReceiptNumber: id(), scope: incomingScope };
    issue(command('RecordCaseReceipt', item.caseId, item), clerk);
    const desk = store.coverage.review(registrar, signed.targetId).desks[0];
    assert.equal(desk.state, expected);
    assert.equal(desk.cut.through, '2');
    assert.equal(desk.through, expected === 'SCOPE_UNCHANGED' ? '3' : '4');
  }
});

test('migration assigns existing original receipts stable positions before subsequent filings', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // A version 1 ledger whose receipts predate the local sequence.
  migrateLedger(db);
  db.exec('DROP TRIGGER append_local_receipt_seq; DROP TABLE local_receipt_sequence; PRAGMA user_version=1');
  const cases = new CaseStore(db, {});
  const cmd = structuredClone(fixtures.find((r) => r.operation === 'RecordCaseReceipt').value);
  const { workspaceId, payload } = cmd,
    meetId = payload.scope.meetId;
  const actor = { permission: 'case-clerk', workspaceId, meetId, principalId: randomUUID() };
  cases.receive(workspaceId, actor, payload);
  migrateLedger(db);
  const second = { ...payload, caseId: randomUUID() };
  cases.receive(workspaceId, actor, second);
  cases.receive(workspaceId, actor, second);
  migrateLedger(db);
  assert.deepEqual(
    db
      .prepare('SELECT seq,case_id FROM local_receipt_sequence ORDER BY seq')
      .all()
      .map((r) => [r.seq, r.case_id]),
    [
      [1, payload.caseId],
      [2, second.caseId],
    ],
  );
});

test('a coverage review continuation cannot combine two different office observations', () => {
  const review = {
    coverageId: randomUUID(),
    desks: Array.from({ length: 19 }, () => ({ deskId: randomUUID(), state: 'MATCHED' })),
  };
  const first = coverageReviewPage(review, new URLSearchParams());
  assert.equal(first.desks.length, 16);
  const params = new URLSearchParams({ from: first.next, snapshot: first.snapshot });
  assert.deepEqual(coverageReviewPage(review, params).desks, review.desks.slice(16));
  review.desks[18].state = 'CHANGED';
  assert.throws(() => coverageReviewPage(review, params), { code: 'RECEIPT_COVERAGE_CHANGED' });
});

test('venue receipt positions require matching active epochs and give holds priority over gaps', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  createLedgerSection(db, 'venue-exchange');
  const self = { id: 'home', epoch: 'here' };
  const peers = new Map();
  const desks = [];
  const identity = db.prepare('INSERT INTO venue_identities VALUES(?,?,0,?,?)');
  const event = db.prepare('INSERT INTO venue_events VALUES(?,?,?,?,?,?,?,NULL)');
  for (const id of ['current', 'empty', 'behind', 'held', 'retired', 'disabled', 'moved']) {
    const epoch = 'remote';
    peers.set(id, { id, epoch, receive: id !== 'disabled' });
    desks.push({ deskId: id, storeEpoch: epoch, source: 'VENUE' });
    identity.run(id, epoch, id === 'retired' || id === 'moved' ? 0 : 1, 'fingerprint');
  }
  identity.run('moved', 'new', 1, 'fingerprint');
  event.run('current', 'remote', 1, 'case', '1', 'digest', '{}');
  for (const id of ['behind', 'held']) event.run(id, 'remote', 2, 'case', '1', 'digest', '{}');
  db.prepare('INSERT INTO venue_holds VALUES(?,?,?,?,?,?)').run('held', 'remote', self.id, self.epoch, 'GAP', 'now');
  const config = { mode: 'ACTIVE', venueSync: { self, peers } };
  const coverage = new ReceiptCoverage(db, { config, blobs: null });
  const positions = () => coverage.positions({ desks }).map(({ through, state }) => [through, state]);
  assert.deepEqual(positions(), [
    ['1', 'OBSERVED'],
    ['0', 'NO_MARKERS'],
    ['0', 'GAP'],
    ['0', 'HELD'],
    [null, 'UNAVAILABLE'],
    [null, 'UNAVAILABLE'],
    [null, 'UNAVAILABLE'],
  ]);
  config.mode = 'RECOVERY';
  assert.deepEqual(
    positions(),
    desks.map(() => [null, 'UNAVAILABLE']),
  );
});
