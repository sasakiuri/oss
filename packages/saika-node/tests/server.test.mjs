// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { NodeStore } from '../src/app/node-store.mjs';
import { startNode } from '../src/main.mjs';
import { authorityPayloadDigest } from '../src/procedure-validation.mjs';
import { createArchive, restoreArchive, verifyArchive } from '../src/records/archive/archive-snapshot.mjs';

import { verifyAthleteAppointment } from './support/athlete-appointment.mjs';
import { verifyDelegations } from './support/delegations.mjs';
import { holdCaseEvidence, verifyHeldArchiveIntegrity } from './support/evidence-holds.mjs';
import { verifyMeetingMinutes } from './support/meeting-minutes.mjs';
import { meetingWorld } from './support/meeting-world.mjs';
import { startTestNode } from './support/node-harness.mjs';
import { verifyOfflineDeskGrants } from './support/offline-desk-grants.mjs';
import { verifyReferralHearing } from './support/referral-hearing.mjs';
import { inspectionIdentity, inspectRestored } from './support/restored-host.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');

/** A case receipt from the shared command fixture, filed in this node's meet. */
function caseFiling(node) {
  const payload = structuredClone(fixtures.find((f) => f.operation === 'RecordCaseReceipt').value.payload);
  payload.scope.meetId = node.config.meetId;
  return node.command('RecordCaseReceipt', payload);
}

test(
  'startup reports STORAGE_FAULT when the office ledger loses write access',
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const node = await startTestNode(t, { mode: null });
    const database = join(node.dir, 'permission-test.sqlite');
    node.config.database = database;
    await node.start();
    await node.stop();
    const mode = statSync(database).mode & 0o777;
    try {
      chmodSync(database, 0o444);
      const main = fileURLToPath(new URL('../src/main.mjs', import.meta.url));
      const run = spawnSync(process.execPath, [main, '--config', node.filename], { encoding: 'utf8', timeout: 15000 });
      assert.ifError(run.error);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /STORAGE_FAULT/);
    } finally {
      chmodSync(database, mode);
    }
  },
);

test('an office extension request is declined before a ledger is created', async (t) => {
  const node = await startTestNode(t, { mode: null });
  for (const plugins of [['unreviewed-paper-index'], { module: 'unreviewed-paper-index' }]) {
    writeFileSync(node.filename, JSON.stringify({ ...node.config, mode: 'ACTIVE', plugins }));
    assert.throws(() => startNode(node.filename), /External plugins are disabled/);
    assert.equal(existsSync(join(node.dir, node.config.database)), false);
  }
});

test('authentication rejects an ambiguous or invalid grant registry until it is repaired', async (t) => {
  const node = await startTestNode(t);
  const grant = { ...node.grant, grantId: randomUUID() };
  const other = { ...grant, principalId: randomUUID(), grantId: randomUUID(), permission: 'case-clerk' };
  const independent = { ...other, tokenSha256: sha(randomUUID()) };
  const capabilities = () => node.call('GET', '/capabilities');
  for (const rows of [
    [grant, other],
    [other, grant],
    [grant, { ...independent, grantId: grant.grantId }],
    [{ ...grant, revokedAt: null }],
    [{ ...grant, revokedTokenSha256: grant.tokenSha256 }],
    [{ ...grant, principalId: 'invalid' }],
    [{ ...grant, validFrom: '2020-01-01' }],
    [grant, { ...independent, permission: 'unknown' }],
  ]) {
    node.saveGrants(...rows);
    const denied = await capabilities();
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'ACCESS_DENIED');
    assert.equal(denied.body.message, 'ACCESS_DENIED');
  }
  const duplicate = '[{"\\u0070ermission":"publication-reader",' + JSON.stringify(grant).slice(1) + ']';
  writeFileSync(join(node.dir, 'grants.json'), duplicate);
  const ambiguous = await capabilities();
  assert.equal(ambiguous.status, 403);
  assert.equal(ambiguous.body.code, 'ACCESS_DENIED');
  // A local registry can legitimately be larger than a single v3 wire command.
  node.saveGrants({ ...independent, note: 'a:'.repeat(150_000) }, grant);
  const recovered = await capabilities();
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.principalId, grant.principalId);
});

test('the server logs a publication reader’s refused command and target', async (t) => {
  const node = await startTestNode(t);
  const { grant, saveGrants, call, send } = node;
  const { workspaceId, meetId } = node.config;
  const receipt = node.command('BeginBlobUpload', {
    uploadId: randomUUID(),
    expectedDigest: 'sha256:' + sha('record'),
    expectedSize: '6',
    mediaType: 'text/plain',
    scope: { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] },
  });
  const reader = { ...grant, permission: 'publication-reader', principalId: randomUUID() };
  saveGrants(reader);
  const warnings = t.mock.method(console, 'warn', () => {});
  const capabilities = (await call('GET', '/capabilities')).body;
  assert.equal(capabilities.principalId, reader.principalId);
  assert.deepEqual(capabilities.supportedCommands, []);
  const rejected = await send(receipt);
  assert.equal(rejected.status, 503);
  assert.equal(rejected.body.code, 'CAPABILITY_UNAVAILABLE');
  assert.equal(warnings.mock.callCount(), 1);
  const entry = JSON.parse(warnings.mock.calls[0].arguments[0]);
  assert.deepEqual(entry, {
    event: 'COMMAND_REFUSED',
    correlationId: rejected.body.correlationId,
    workspaceId,
    principalId: reader.principalId,
    operation: receipt.operation,
    targetId: receipt.targetId,
    commandId: receipt.commandId,
    code: rejected.body.code,
  });
});

test('rejects repeated JSON field names before filing or storing a command acknowledgement', async (t) => {
  const node = await startTestNode(t);
  const { call } = node;
  node.saveGrants({ ...node.grant, permission: 'case-clerk' });
  const filing = caseFiling(node);
  const fixture = filing.payload;
  const original = JSON.stringify(filing);
  for (const repeated of ['"facts"', String.raw`"f\u0061cts"`]) {
    const bytes = original.replace('"facts":', repeated + ':"Earlier statement","facts":');
    assert.notEqual(bytes, original);
    const rejected = await call('POST', '/commands', bytes, { 'content-type': 'application/json' });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.code, 'INVALID_JSON');
    assert.equal((await call('GET', '/resources/cases/' + fixture.caseId)).status, 404);
    assert.equal((await call('GET', '/commands/' + filing.commandId)).status, 404);
  }
});

test('an offline records desk honors local revocation and its shift expiry before resuming filings', async (t) => {
  const node = await startTestNode(t);
  node.saveGrants({ ...node.grant, permission: 'case-clerk' });
  const filing = caseFiling(node);
  assert.equal((await node.send(filing)).status, 200);
  const record = (await node.call('GET', '/resources/cases/' + filing.payload.caseId)).body;
  // The scenario restores grants.json in its own hook, which must run before the node's directory is removed.
  await t.test('for a filed case', (desk) =>
    verifyOfflineDeskGrants(desk, { dir: node.dir, grant: node.grant, call: node.call, filing, record }),
  );
});

test('HTTPS enrollment, atomic submissions, private reads, restart and recovery', async (t) => {
  // The restored host at the end compares this day's receipt and decisions with archives taken before they were
  // recorded, so the referral hearing runs on this ledger after the early filings. Scenarios that build on the
  // hearing's records run in their own tests below.
  const node = await startTestNode(t);
  const { dir, config, grant, token, call, send, command, saveGrants } = node;
  const { workspaceId, meetId } = config;
  const read = (name) => readFileSync(join(dir, name));
  const start = (mode) => node.start(mode);
  const stop = () => node.stop();
  assert.equal((await call('GET', '/capabilities', null, { authorization: '' })).status, 401);
  await assert.rejects(call('GET', '/capabilities', null, {}, false));
  assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, [
    'BeginBlobUpload',
    'CompleteBlobUpload',
  ]);
  const caps = (await call('GET', '/capabilities')).body;
  assert.equal(caps.principalId, grant.principalId);
  assert.equal(caps.workspaceId, workspaceId);
  assert.equal(caps.meetId, meetId);
  assert.equal(
    (await call('POST', '/commands', '{}', { 'if-saika-principal': randomUUID(), 'content-type': 'application/json' }))
      .status,
    412,
  );
  const otherDesk = await call('POST', '/commands', '{}', {
    'if-saika-profile': randomUUID(),
    'content-type': 'application/json',
  });
  assert.equal(otherDesk.status, 412);
  assert.equal(otherDesk.body.code, 'PROFILE_CHANGED');
  assert.equal((await call('GET', '/capabilities', null, { 'if-saika-profile': caps.profileId })).status, 200);
  const uploadId = randomUUID();
  const content = Buffer.from('record');
  const digest = 'sha256:' + sha(content);
  const receipt = command('BeginBlobUpload', {
    uploadId,
    expectedDigest: digest,
    expectedSize: '6',
    mediaType: 'text/plain',
    scope: { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] },
  });
  assert.equal((await send({ ...receipt, expiresAt: '2000-01-01T00:00:00Z' })).status, 410);
  assert.equal((await send({ ...receipt, workspaceId: randomUUID() })).status, 404);
  const created = await send(receipt);
  assert.equal(created.status, 200);
  assert.equal(created.body.resultRef.id, uploadId);
  assert.equal((await send(receipt)).body.replayed, true);
  assert.equal((await send({ ...receipt, payload: { ...receipt.payload, mediaType: 'other' } })).status, 409);
  const ref = (await call('GET', '/resources/blob-uploads?limit=1')).body.items[0];
  assert.deepEqual(ref, created.body.resultRef);
  const chunk = (data, range) =>
    call('PUT', '/blob-uploads/' + uploadId + '/content', data, {
      'content-type': 'application/octet-stream',
      'content-range': range,
    });
  assert.equal((await chunk(content.subarray(0, 2), 'bytes 0-1/6')).body.acceptedOffset, '2');
  const final = command('CompleteBlobUpload', { uploadId, expectedDigest: digest, expectedSize: '6' });
  assert.equal((await send(final)).status, 409);
  assert.equal((await call('GET', '/blobs/' + digest)).status, 404);
  await stop();
  await start('ACTIVE');
  assert.equal((await call('GET', '/resources/blob-uploads/' + uploadId)).body.acceptedOffset, '2');
  assert.equal((await chunk(content.subarray(2), 'bytes 2-5/6')).body.acceptedOffset, '6');
  assert.equal((await send(final)).status, 200);
  assert.deepEqual((await call('GET', '/blobs/' + digest)).body, content);
  saveGrants({ ...grant, principalId: randomUUID() });
  assert.equal((await call('GET', '/blobs/' + digest)).status, 404);
  assert.equal((await send(final)).status, 404);
  assert.equal((await call('GET', '/commands/' + receipt.commandId)).status, 404);
  saveGrants({ ...grant, permission: 'case-clerk' });
  assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, [
    'RecordCaseReceipt',
    'RecordAppealReceipt',
    'RecordPartySubmission',
    'RecordExternalDecisionEvidence',
  ]);
  assert.equal((await call('GET', '/blobs/' + digest)).status, 404);
  const fixture = structuredClone(fixtures.find((f) => f.operation === 'RecordCaseReceipt').value.payload);
  fixture.scope.meetId = meetId;
  const originalClock = { localTime: '2026-11-01T01:30', timeZone: 'America/New_York', offset: '-05:00' };
  Object.assign(fixture.receiptEvidence, { occurredAt: '2026-11-01T06:30:00.000Z', occurredSource: originalClock });
  fixture.synchronizedAt = '2026-11-01T05:30:00Z';
  fixture.synchronizedSource = { ...originalClock, offset: '-04:00' };
  const inconsistent = {
    ...fixture,
    receiptEvidence: { ...fixture.receiptEvidence, occurredAt: '2026-11-01T05:30:00.000Z' },
  };
  assert.equal((await send(command('RecordCaseReceipt', inconsistent))).status, 422);
  const wrongZone = { ...fixture, synchronizedSource: { ...fixture.synchronizedSource, timeZone: 'Asia/Tokyo' } };
  assert.equal((await send(command('RecordCaseReceipt', wrongZone))).status, 422);
  const beforeFiling = join(dir, 'before-filing');
  const beforeFilingManifest = await createArchive(join(dir, config.database), beforeFiling);
  const filing = command('RecordCaseReceipt', fixture);
  const received = await send(filing);
  assert.equal(received.status, 200, JSON.stringify(received.body));
  assert.equal(received.body.resultRef.kind, 'cases');
  const record = (await call('GET', '/resources/cases/' + fixture.caseId)).body;
  assert.deepEqual(record.received.occurredSource, originalClock);
  assert.deepEqual(record.synchronizedSource, fixture.synchronizedSource);
  const scopedDocument = '/blobs/' + digest + '/cases/' + fixture.caseId;
  assert.equal((await call('GET', scopedDocument)).status, 404);
  saveGrants(grant);
  assert.deepEqual((await call('GET', scopedDocument)).body, content);
  assert.equal((await call('GET', '/blobs/' + digest + '/cases/' + randomUUID())).status, 404);
  saveGrants({ ...grant, principalId: randomUUID() });
  assert.equal((await call('GET', scopedDocument)).status, 404);
  saveGrants({ ...grant, permission: 'case-clerk' });
  assert.equal(record.admissibility, 'UNDECIDED');
  assert.equal(record.lifecycle, 'OPEN');
  assert.equal((await send(filing)).body.replayed, true);
  const conflict = command('RecordCaseReceipt', { ...fixture, facts: 'An unrelated filing with the same case ID.' });
  const firstRejection = await send(conflict);
  assert.equal(firstRejection.status, 409);
  assert.equal(firstRejection.body.code, 'CASE_RECEIPT_CONFLICT');
  const storedRejection = (await call('GET', '/commands/' + conflict.commandId)).body;
  assert.equal(storedRejection.phase, 'REJECTED');
  assert.deepEqual(storedRejection.problem, firstRejection.body);
  await stop();
  await start('ACTIVE');
  assert.deepEqual(await send(conflict), firstRejection);
  assert.equal((await send({ ...conflict, payload: fixture })).body.code, 'COMMAND_ID_CONFLICT');
  const addition = structuredClone(fixtures.find((f) => f.operation === 'RecordPartySubmission').value.payload);
  addition.caseId = fixture.caseId;
  addition.expectedCaseRevision = record.caseRevision;
  const added = await send(command('RecordPartySubmission', addition));
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const outcome = (await call('GET', added.body.resultRef.href.slice('/api/v3'.length))).body;
  assert.equal(outcome.relatedRefs[0].id, fixture.caseId);
  assert.deepEqual((await call('GET', '/resources/ledger-outcomes?caseId=' + fixture.caseId)).body.items, [
    added.body.resultRef,
  ]);
  assert.deepEqual((await call('GET', '/resources/ledger-outcomes?caseId=' + randomUUID())).body.items, []);
  assert.deepEqual(
    (await call('GET', '/resources/ledger-outcomes?caseId=' + fixture.caseId + '&after=' + added.body.resultRef.id))
      .body.items,
    [],
  );
  assert.equal((await call('GET', '/blobs/' + outcome.recordDigest)).status, 200);
  assert.equal((await call('GET', '/resources/cases/' + fixture.caseId)).body.caseRevision, '2');
  const originalPath = '/resources/cases/' + fixture.caseId + '?revision=1';
  assert.deepEqual(await call('GET', originalPath), { status: 200, body: record });
  assert.equal((await call('GET', '/resources/cases/' + fixture.caseId + '?revision=2')).status, 400);
  saveGrants({ ...grant, permission: 'case-clerk', principalId: randomUUID() });
  assert.equal((await call('GET', originalPath)).status, 404);
  saveGrants({ ...grant, permission: 'case-clerk' });

  const scope = fixture.scope;
  const approvedBundle = {
    bundleId: randomUUID(),
    revision: '1',
    scope,
    deadlinePolicies: [],
    appealPolicies: [],
    noticePolicies: [],
    publicationPolicies: [],
    activation: 'UNVERIFIED',
  };
  approvedBundle.bundleDigest = authorityPayloadDigest(approvedBundle);
  const refs = [{ kind: 'DOCUMENT', digest }];
  const registration = command('RegisterProcedureBundle', { bundle: approvedBundle, authorityEvidence: refs });
  const { approve } = node;
  approve();
  saveGrants({ ...grant, permission: 'authority-registrar' });
  assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, []);
  assert.equal((await send(registration)).status, 503);
  approve({
    workspaceId,
    meetId,
    principalId: grant.principalId,
    authorityId: randomUUID(),
    operation: registration.operation,
    payloadDigest: authorityPayloadDigest(registration.payload),
    validFrom: grant.validFrom,
    validUntil: grant.validUntil,
    verifiedByPersonId: randomUUID(),
    verificationMethod: 'Fixture only',
    evidenceRefs: refs,
  });
  assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, ['RegisterProcedureBundle']);
  assert.equal((await send(registration)).status, 200);
  assert.equal(
    (await call('GET', '/resources/procedure-bundles/' + approvedBundle.bundleId)).body.activation,
    'UNVERIFIED',
  );
  const beforeRulings = join(dir, 'before-rulings');
  const beforeManifest = await createArchive(join(dir, config.database), beforeRulings);
  assert.ok(beforeManifest.metadata.verifiedBlobs > 0);
  let handover;
  await t.test('individual ruling, panel challenge, appeal, handover and manual reconciliation over mTLS', async () => {
    handover = await verifyReferralHearing({
      call,
      command,
      send,
      grant,
      saveGrants,
      approve,
      refs,
      config,
      restart: async () => {
        await stop();
        await start('ACTIVE');
      },
    });
  });
  await stop();
  await t.test('a restored host requires a separate identity and exposes only private reads', async (recovery) => {
    const backup = join(dir, 'backup'),
      restored = join(dir, 'restored');
    const manifest = await createArchive(join(dir, config.database), backup);
    const snapshot = join(backup, 'snapshot');
    assert.deepEqual(readdirSync(snapshot).sort(), ['ledger.sqlite3', 'manifest.json']);
    for (const name of readdirSync(snapshot)) {
      const bytes = readFileSync(join(snapshot, name));
      for (const secret of [token, read('server.key'), read('ca.key'), read('client.key')])
        assert.equal(bytes.includes(secret), false);
    }
    const sourceLedger = join(dir, config.database);
    const unavailable = sourceLedger + '.offline';
    renameSync(sourceLedger, unavailable);
    recovery.after(() => renameSync(unavailable, sourceLedger));
    const [decisionFile, nextFile] = handover.decisions.map((decision) => {
      const file = join(dir, decision.decisionId + '.json');
      writeFileSync(file, JSON.stringify(decision), { mode: 0o600 });
      return file;
    });
    const cli = fileURLToPath(new URL('../src/archive.mjs', import.meta.url));
    const compare = (...args) =>
      JSON.parse(execFileSync(process.execPath, [cli, ...args], { stdio: 'pipe', encoding: 'utf8' }));
    assert.throws(
      () =>
        compare('restore', beforeRulings, restored, '--sha256', beforeManifest.file.sha256, '--decision', decisionFile),
      /Expected decision is missing/,
    );
    assert.equal(existsSync(restored), false);
    const receiptFile = join(dir, 'filing.json');
    writeFileSync(receiptFile, JSON.stringify(record), { mode: 0o600 });
    const differentFile = join(dir, 'different-filing.json');
    writeFileSync(differentFile, JSON.stringify({ ...record, facts: 'A different account.' }), { mode: 0o600 });
    assert.throws(() => compare('restore', backup, restored, '--receipt', differentFile), /Receipt differs/);
    assert.equal(existsSync(restored), false);
    assert.throws(
      () =>
        compare(
          'restore',
          beforeFiling,
          restored,
          '--sha256',
          beforeFilingManifest.file.sha256,
          '--receipt',
          receiptFile,
        ),
      /Expected receipt is missing/,
    );
    assert.equal(existsSync(restored), false);
    const expected = ['--decision', decisionFile, '--decision', nextFile, '--receipt', receiptFile];
    const checked = compare('verify', backup, '--sha256', manifest.file.sha256, ...expected);
    assert.deepEqual(
      checked.verifiedDecisions,
      handover.decisions.map((d) => d.decisionId),
    );
    await recovery.test('compares an independently numbered successor to its own immutable row', async () => {
      const original = handover.decisions[0];
      const successor = {
        ...original,
        decisionId: randomUUID(),
        decisionRevision: '2',
        supersedesDecisionId: original.decisionId,
      };
      const file = join(dir, 'successor.sqlite3');
      copyFileSync(join(snapshot, 'ledger.sqlite3'), file);
      const db = new DatabaseSync(file);
      try {
        db.prepare(
          `INSERT INTO procedure_records (workspace,case_id,kind,id,version,actor,entered_at,record)
          SELECT workspace,case_id,kind,?,1,actor,entered_at,? FROM procedure_records
          WHERE workspace=? AND kind='decisions' AND id=? AND version=1`,
        ).run(successor.decisionId, JSON.stringify(successor), grant.workspaceId, original.decisionId);
      } finally {
        db.close();
      }
      const backup = join(dir, 'successor-backup');
      const copy = await createArchive(file, backup);
      const checked = await verifyArchive(backup, { sha256: copy.file.sha256, decisions: [original, successor] });
      assert.deepEqual(checked.verifiedDecisions, [original.decisionId, successor.decisionId]);
      await assert.rejects(
        verifyArchive(backup, { sha256: copy.file.sha256, decisions: [{ ...successor, decisionRevision: '1' }] }),
        /Expected decision is missing/,
      );
    });
    const changed = structuredClone(handover.decisions[1]);
    changed.proposal.reasoning += ' Contradictory external copy.';
    const changedFile = join(dir, 'different-ruling.json');
    writeFileSync(changedFile, JSON.stringify(changed), { mode: 0o600 });
    assert.throws(
      () => compare('verify', backup, '--decision', decisionFile, '--decision', changedFile),
      /Decision differs/,
    );
    await recovery.test(
      'inventories missing and conflicting independent records without merging archive editions',
      () => {
        const inspect = (directory, sha256, files, status) => {
          const run = spawnSync(process.execPath, [cli, 'compare-records', directory, '--sha256', sha256, ...files], {
            encoding: 'utf8',
          });
          assert.equal(run.status, status, run.stderr);
          return JSON.parse(run.stdout);
        };
        assert.equal(existsSync(sourceLedger), false);
        assert.throws(
          () => compare('compare-records', backup, '--receipt', receiptFile, '--sha256', beforeManifest.file.sha256),
          /does not match the expected archive digest/,
        );
        assert.throws(() => compare('compare-records', backup), /at least one independent/);
        const noticeFile = join(dir, 'independent-service.json');
        const alteredFile = join(dir, 'disputed-service.json');
        const notice = handover.receivedNotice;
        writeFileSync(noticeFile, JSON.stringify(notice), { mode: 0o600 });
        const altered = { ...notice, recipientRefs: [randomUUID()] };
        writeFileSync(alteredFile, JSON.stringify(altered), { mode: 0o600 });
        const candidates = [
          ...expected,
          '--receipt',
          differentFile,
          '--decision',
          changedFile,
          '--notice',
          noticeFile,
          '--notice',
          alteredFile,
        ];
        const earlier = inspect(beforeRulings, beforeManifest.file.sha256, candidates, 2);
        const latest = inspect(backup, manifest.file.sha256, candidates, 2);
        assert.deepEqual(
          [earlier.workspaceId, earlier.meetId, earlier.archiveSha256],
          [workspaceId, meetId, beforeManifest.file.sha256],
        );
        assert.equal(latest.archiveSha256, manifest.file.sha256);
        assert.deepEqual(
          earlier.decisions.map((row) => row.status),
          ['MISSING', 'MISSING', 'MISSING'],
        );
        assert.deepEqual(
          latest.decisions.map((row) => row.status),
          ['MATCH', 'MATCH', 'DIFFERENT'],
        );
        assert.deepEqual(
          earlier.receipts.map((row) => row.status),
          ['MATCH', 'DIFFERENT'],
        );
        assert.deepEqual(latest.receipts, earlier.receipts);
        const serviceIdentity = { caseId: notice.caseId, decisionId: notice.decisionId, noticeId: notice.noticeId };
        assert.deepEqual(
          earlier.notices,
          [notice, altered].map(() => ({ ...serviceIdentity, status: 'MISSING' })),
        );
        assert.deepEqual(latest.notices, [
          { ...serviceIdentity, status: 'MATCH' },
          { ...serviceIdentity, status: 'DIFFERENT' },
        ]);
        assert.deepEqual(inspect(backup, manifest.file.sha256, ['--notice', noticeFile], 0).notices, [
          latest.notices[0],
        ]);
        assert.equal(earlier.receipts[0].receiptNumber, record.receiptNumber);
        assert.equal(latest.decisions[2].decisionId, changed.decisionId);
        assert.equal(latest.decisions[2].decisionRevision, changed.decisionRevision);
        assert.equal(inspect(backup, manifest.file.sha256, expected, 0).decisions.length, 2);
        const history = compare(
          'compare-case',
          backup,
          backup,
          '--case',
          handover.caseId,
          '--sha256',
          manifest.file.sha256,
          '--other-sha256',
          manifest.file.sha256,
        );
        assert.equal(history.state, 'MATCH');
        assert.equal(history.left.head.kind, 'PROCEDURE');
        assert.equal(history.commonThrough, history.left.head.revision);
        assert.equal(history.left.writer.ownerEpoch, config.ownerEpoch);
        assert.equal(existsSync(restored), false);
      },
    );
    const receipt = compare('restore', backup, restored, '--sha256', manifest.file.sha256, ...expected);
    assert.deepEqual(checked.verifiedReceipts, [record.receiptNumber]);
    assert.deepEqual(receipt.verifiedReceipts, checked.verifiedReceipts);
    assert.deepEqual(receipt.verifiedDecisions, checked.verifiedDecisions);
    assert.equal(receipt.state, 'RECOVERY_HOLD');
    assert.deepEqual(JSON.parse(readFileSync(join(restored, 'recovery', 'restore.json'))), receipt);

    config.database = join(restored, 'recovery', 'ledger.sqlite3');
    await assert.rejects(start('ACTIVE'), /requires recovery mode/);
    const inspection = inspectionIdentity(node);
    config.grants = inspection.grants;
    config.venueSync = join(dir, 'unavailable-production-venue.json');
    inspection.grant(handover.official);
    const activeProfile = config.profileId;
    config.profileId = randomUUID();
    await assert.rejects(start('REPLAY'), /separate.*identity/i);
    Object.assign(config, inspection.service);
    config.profileId = activeProfile;
    await assert.rejects(start('RECOVERY'), /separate.*identity/i);
    config.profileId = randomUUID();
    for (const mode of ['RECOVERY', 'REPLAY']) {
      inspection.grant(handover.official);
      await start(mode);
      assert.equal((await call('GET', '/capabilities', null, { authorization: 'Bearer ' + token })).status, 403);
      const capabilities = (await call('GET', '/capabilities')).body;
      assert.equal(capabilities.profileId, config.profileId);
      assert.equal(capabilities.mode, mode);
      assert.deepEqual(capabilities.supportedCommands, []);
      const path = '/resources/cases/' + handover.caseId + '?deskActions=1';
      const before = (await call('GET', path)).body;
      assert.equal(before.closureRecord.closure, 'REFERRED');
      assert.deepEqual(before.relatedCaseIds, []);
      assert.equal(before.deskActions.canCloseHandover, false);
      for (const operation of ['IssueDecision', 'BeginResourceRelease']) {
        const cmd = structuredClone(fixtures.find((row) => row.operation === operation).value);
        cmd.workspaceId = workspaceId;
        cmd.commandId = randomUUID();
        assert.equal((await send(cmd)).body.code, 'CAPABILITY_UNAVAILABLE');
        assert.equal((await call('GET', '/commands/' + cmd.commandId)).status, 404);
      }
      assert.deepEqual((await call('GET', path)).body, before);
      inspection.grant(grant);
      assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, []);
      assert.equal((await send(final)).body.code, 'CAPABILITY_UNAVAILABLE');
      assert.equal((await chunk(content, 'bytes 0-5/6')).status, 503);
      assert.deepEqual((await call('GET', '/blobs/' + digest)).body, content);
      inspection.grant();
      assert.equal((await call('GET', '/blobs/' + digest)).status, 403);
      await stop();
    }
    const legacy = join(dir, 'legacy.sqlite3');
    new NodeStore({ ...config, mode: 'ACTIVE', database: legacy, venueSync: undefined }).close();
    const oldBackup = join(dir, 'old-backup'),
      oldRestore = join(dir, 'old-restore');
    const oldManifest = await createArchive(legacy, oldBackup);
    await restoreArchive(oldBackup, oldRestore, { sha256: oldManifest.file.sha256 });
    config.database = join(oldRestore, 'recovery', 'ledger.sqlite3');
    await assert.rejects(start('RECOVERY'), /no active service identity history/);
    config.recoverySourceIdentity = {
      profileId: activeProfile,
      publicKeySha256: sha(new X509Certificate(read('server.pem')).publicKey.export({ type: 'spki', format: 'der' })),
    };
    const sourceIdentity = config.recoverySourceIdentity;
    config.recoverySourceIdentity = { ...sourceIdentity, publicKeySha256: [sourceIdentity.publicKeySha256] };
    await assert.rejects(start('RECOVERY'), /no active service identity history/);
    config.recoverySourceIdentity = sourceIdentity;
    const inspectionProfile = config.profileId;
    config.profileId = activeProfile;
    await assert.rejects(start('RECOVERY'), /separate.*identity/i);
    config.profileId = inspectionProfile;
    inspection.grant(handover.official);
    await start('RECOVERY');
    assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, []);
    await stop();
  });
});

test('records technical meeting minutes and leaves the adopted edition unchanged', async (t) => {
  const node = await startTestNode(t);
  const { call, command, send, grant, saveGrants } = node;
  const { refs, meetingContext } = await meetingWorld(node);
  const { appointment, bundle, manifest, routingPolicy } = meetingContext;
  assert.equal(appointment.eligibleFunctions.length, 15);
  assert.deepEqual(manifest.verifiedByAppointmentIds, [appointment.appointmentId]);
  assert.deepEqual(
    manifest.authorityPolicyPins.map((pin) => pin.policyId),
    [routingPolicy.policyId],
  );
  assert.deepEqual(
    bundle.appealPolicies.map((rule) => rule.admissibilityAuthorityPolicyId),
    [routingPolicy.policyId],
  );
  const meeting = await verifyMeetingMinutes({ call, command, send, grant, saveGrants, refs, ...meetingContext });
  await inspectRestored(node, async (inspectAs) => {
    inspectAs(meeting.enrollment);
    assert.deepEqual((await call('GET', meeting.path)).body, meeting.record);
    assert.deepEqual((await call('GET', meeting.path + '/minutes')).body, meeting.minutes);
    assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, []);
    assert.equal((await send(meeting.original)).status, 503);
  });
});

test('a documented delegation permits scoped filings and requires an instrument for every onward assignment', async (t) => {
  const node = await startTestNode(t);
  const { call, command, send, grant, saveGrants, approve } = node;
  const { refs, filing, meetingContext } = await meetingWorld(node);
  const meeting = await verifyMeetingMinutes({ call, command, send, grant, saveGrants, refs, ...meetingContext });
  const delegation = await verifyDelegations({
    filing: filing.payload,
    call,
    command,
    send,
    grant,
    saveGrants,
    refs,
    approve,
    meeting,
    ...meetingContext,
  });
  await inspectRestored(node, async (inspectAs) => {
    for (const [actor, url, expected] of [
      [delegation.registrar, delegation.url, delegation.original],
      [delegation.recorder, delegation.filedUrl, delegation.filed],
    ]) {
      inspectAs(actor);
      assert.deepEqual((await call('GET', url)).body, expected);
    }
  });
});

test('a domestic dual-role review permits minutes only outside the candidate’s entered events', async (t) => {
  const node = await startTestNode(t);
  const { call, command, send, grant, saveGrants, approve } = node;
  const { refs, meetingContext } = await meetingWorld(node);
  const meeting = await verifyMeetingMinutes({ call, command, send, grant, saveGrants, refs, ...meetingContext });
  const athlete = await verifyAthleteAppointment({
    call,
    command,
    send,
    grant,
    saveGrants,
    approve,
    refs,
    meeting,
    ...meetingContext,
  });
  await inspectRestored(node, async (inspectAs) => {
    inspectAs(athlete.registrar);
    assert.deepEqual((await call('GET', athlete.url)).body, athlete.record);
  });
});

test('case-authorized evidence holds require an explicit documented release', async (t) => {
  const node = await startTestNode(t);
  const { dir, grant, call, send } = node;
  const { refs, filing, document, meetingContext } = await meetingWorld(node);
  const held = await holdCaseEvidence(node, {
    caseId: filing.payload.caseId,
    uploadId: document.uploadId,
    refs,
    meetingContext,
  });
  const archive = await inspectRestored(node, async (inspectAs) => {
    inspectAs(held.custodian);
    assert.deepEqual((await call('GET', held.path)).body, held.released);
    assert.equal((await call('GET', held.activePath)).body.state, 'ACTIVE');
    assert.deepEqual((await call('GET', held.prefixPath)).body, held.prefix);
    const disputed = await call('GET', held.disputedPath);
    assert.equal(disputed.headers['saika-upload-state'], 'FAILED');
    assert.equal(disputed.headers['saika-expected-digest'], held.declaredDigest);
    assert.deepEqual(disputed.body, held.received);
    assert.equal((await send(held.cmd)).status, 503);
  });
  await t.test('an incomplete held range or missing hold membership prevents archive publication', async () => {
    await verifyHeldArchiveIntegrity(
      join(archive.path, 'snapshot', 'ledger.sqlite3'),
      dir,
      grant.workspaceId,
      held.archived,
    );
  });
});

test('a records desk without usable credentials can preserve the original while service access is unavailable', async (t) => {
  const node = await startTestNode(t);
  const { dir, config, grant, call, send, command, saveGrants } = node;
  const start = (mode) => node.start(mode);
  const stop = () => node.stop();
  const receipt = command('BeginBlobUpload', {
    uploadId: randomUUID(),
    expectedDigest: 'sha256:' + sha('record'),
    expectedSize: '6',
    mediaType: 'text/plain',
    scope: { meetId: config.meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] },
  });
  assert.equal((await send(receipt)).status, 200);
  saveGrants({ ...grant, permission: 'case-clerk' });
  const filing = caseFiling(node);
  assert.equal((await send(filing)).status, 200);
  const { caseId } = filing.payload;
  const record = (await call('GET', '/resources/cases/' + caseId)).body;
  const addition = structuredClone(fixtures.find((f) => f.operation === 'RecordPartySubmission').value.payload);
  Object.assign(addition, { caseId, expectedCaseRevision: record.caseRevision });
  assert.equal((await send(command('RecordPartySubmission', addition))).status, 200);
  // The original filing, read as the first revision of a case that has a later entry.
  const originalPath = '/resources/cases/' + caseId + '?revision=1';
  await stop();
  // Nothing restores the grants or the key afterwards: the node's directory is removed after the test.
  const grantFile = join(dir, config.grants);
  saveGrants();
  await start('ACTIVE');
  try {
    assert.equal((await call('GET', originalPath)).body.code, 'ACCESS_DENIED');
    assert.equal((await send(receipt)).body.code, 'ACCESS_DENIED');
  } finally {
    await stop();
  }

  const key = join(dir, config.key);
  renameSync(key, key + '.unavailable');
  const ledger = join(dir, config.database);
  const originalDigest = sha(readFileSync(ledger));
  await assert.rejects(start('ACTIVE'), {
    code: 'ENOENT',
    message: /TLS private key.*unavailable[\s\S]*archive\.mjs[\s\S]*authorized/i,
  });
  const backup = join(dir, 'key-loss-archive');
  const cli = fileURLToPath(new URL('../src/archive.mjs', import.meta.url));
  const run = (...args) =>
    JSON.parse(execFileSync(process.execPath, [cli, ...args], { stdio: 'pipe', encoding: 'utf8' }));
  const manifest = run('create', ledger, backup);
  const copy = join(dir, 'key-loss-receipt.json');
  writeFileSync(copy, JSON.stringify(record));
  const verified = run('verify', backup, '--sha256', manifest.file.sha256, '--receipt', copy);
  assert.deepEqual(verified.verifiedReceipts, [record.receiptNumber]);
  assert.equal(sha(readFileSync(ledger)), originalDigest);
  assert.deepEqual(JSON.parse(readFileSync(grantFile)), []);
  assert.equal(existsSync(key), false);
});
