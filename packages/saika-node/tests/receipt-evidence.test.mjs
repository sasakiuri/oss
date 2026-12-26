// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { serverIdentityOptions } from '@sasakiuri/saika-protocol/v3-node/tls-identity';

import { NodeStore } from '../src/app/node-store.mjs';
import { createNodeServer } from '../src/http/server.mjs';
import { receiptEvidence } from '../src/receipt-evidence.mjs';

import { certificates } from './support/certificates.mjs';
import { renewDuringUpload } from './support/office-credential-renewal.mjs';
import { startStubOffice, wireSample } from './support/stub-office.mjs';
import { fileVenueMedia } from './support/venue-media-reference.mjs';
import { workDirectory } from './support/work-dir.mjs';

const digest = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

test('preserve and reconcile private paper records against a selected receipt over mTLS', async (t) => {
  const dir = workDirectory('receipt-evidence');
  let store, server;
  t.after(async () => {
    try {
      if (server?.listening) {
        const stopped = once(server, 'close');
        server.close();
        await stopped;
      }
      store?.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  certificates(dir);
  const read = (name) => readFileSync(join(dir, name));
  const write = (name, data) => writeFileSync(join(dir, name), data);
  const json = (name, value) => write(name, JSON.stringify(value));
  const workspaceId = randomUUID(),
    meetId = randomUUID(),
    principalId = randomUUID();
  const config = {
    workspaceId,
    meetId,
    profileId: randomUUID(),
    mode: 'ACTIVE',
    database: join(dir, 'ledger.sqlite3'),
    grants: join(dir, 'grants.json'),
    blobQuotaBytes: 4 * 1024 * 1024,
    uploadLifetimeMs: 600000,
  };
  const start = async () => {
    store = new NodeStore(config);
    server = createNodeServer(config, { ca: read('ca.pem'), cert: read('server.pem'), key: read('server.key') }, store);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  };
  await start();
  const grants = ['case-clerk', 'evidence-submitter'].map((permission) => {
    const token = randomBytes(32).toString('hex');
    write(permission + '.token', token);
    json(permission + '.json', {
      origin: 'https://127.0.0.1:' + server.address().port,
      workspaceId,
      meetId,
      principalId,
      caFile: 'ca.pem',
      keyFile: 'client.key',
      certificateFile: 'client.pem',
      bearerTokenFile: permission + '.token',
    });
    return {
      workspaceId,
      meetId,
      principalId,
      permission,
      ...(permission === 'case-clerk' ? { personId: randomUUID() } : {}),
      tokenSha256: digest(token).slice(7),
      certificateFingerprint256: new X509Certificate(read('client.pem')).fingerprint256,
      validFrom: new Date(Date.now() - 1000).toISOString(),
      validUntil: new Date(Date.now() + 600000).toISOString(),
    };
  });
  json('grants.json', grants);
  const cmd = (operation, payload) => ({
    schemaVersion: '3.0',
    workspaceId,
    operation,
    commandId: randomUUID(),
    targetId: payload.caseId,
    expiresAt: new Date(Date.now() + 600000).toISOString(),
    payload,
  });
  const receipt = structuredClone(fixtures.find((row) => row.operation === 'RecordCaseReceipt').value.payload);
  receipt.scope.meetId = meetId;
  const { caseId } = receipt;
  store.submit(grants[0], Buffer.from(JSON.stringify(cmd('RecordCaseReceipt', receipt))));
  const file = Buffer.alloc(1048583, 0x64);
  write('document', file);
  const documentDigest = digest(file);
  const filing = cmd('RecordPartySubmission', {
    caseId,
    expectedCaseRevision: '1',
    partyId: randomUUID(),
    submissionKind: 'EVIDENCE',
    text: 'The original paper attendance register.',
    received: receipt.receiptEvidence,
    evidenceRefs: [{ kind: 'DOCUMENT', digest: documentDigest }],
  });
  json('filing.json', filing);
  const common = {
    clerk: join(dir, 'case-clerk.json'),
    submitter: join(dir, 'evidence-submitter.json'),
    file: join(dir, 'document'),
  };
  const submit = () => receiptEvidence('submit', { ...common, command: join(dir, 'filing.json') });

  const serverKey = () =>
    createHash('sha256')
      .update(new X509Certificate(read('server.pem')).publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex');
  const pinProfiles = (pin) => {
    for (const name of ['case-clerk.json', 'evidence-submitter.json'])
      json(name, { ...JSON.parse(read(name)), serverPublicKeySha256: pin });
  };
  let httpRequests = 0;
  const countRequests = () => httpRequests++;
  server.on('request', countRequests);
  pinProfiles('0'.repeat(64));
  await assert.rejects(submit(), /TLS public key/);
  assert.equal(httpRequests, 0);
  pinProfiles('invalid pin');
  await assert.rejects(submit(), /TLS public key/);
  assert.equal(httpRequests, 0);
  server.off('request', countRequests);
  pinProfiles(serverKey());
  const nameCheck = serverIdentityOptions(serverKey()).checkServerIdentity;
  assert.equal(
    nameCheck('unrelated.invalid', new X509Certificate(read('server.pem')).toLegacyObject()).code,
    'ERR_TLS_CERT_ALTNAME_INVALID',
  );
  write('document', 'different source supplied before archival');
  await assert.rejects(submit(), /does not match the document reference/);
  assert.deepEqual(store.blobs.list(workspaceId, principalId, null, 2), []);
  write('document', file);

  // Lose the first range acknowledgement after the server has persisted its bytes.
  let socket,
    interrupt = true;
  server.prependListener('request', (req) => {
    if (req.method === 'PUT') socket = req.socket;
  });
  const put = store.blobs.put.bind(store.blobs);
  store.blobs.put = (...args) => {
    const result = put(...args);
    if (interrupt) {
      interrupt = false;
      socket.destroy();
    }
    return result;
  };
  await assert.rejects(submit());
  const [uploadId] = store.blobs.list(workspaceId, principalId, null, 2);
  assert.equal(store.blobs.get(workspaceId, principalId, uploadId).acceptedOffset, '1048576');
  assert.equal(store.entries.getCase(workspaceId, grants[0], caseId).caseRevision, '1');

  const savedCommand = read('filing.json');
  await t.test(
    'keeps the original and the accepted range through office certificate expiry and reenrollment',
    async () => {
      await renewDuringUpload({
        dir,
        server,
        submit,
        grants,
        config,
        checkSaved() {
          assert.deepEqual(read('filing.json'), savedCommand);
          assert.deepEqual(read('document'), file);
          assert.deepEqual(store.blobs.list(workspaceId, principalId, null, 2), [uploadId]);
          assert.equal(store.blobs.get(workspaceId, principalId, uploadId).acceptedOffset, '1048576');
          assert.equal(store.entries.getCase(workspaceId, grants[0], caseId).caseRevision, '1');
        },
      });
    },
  );
  const resumedRanges = [];
  const trackRange = (req) => {
    if (req.method === 'PUT') resumedRanges.push(req.headers['content-range']);
  };
  server.on('request', trackRange);
  const result = await submit();
  server.off('request', trackRange);
  assert.deepEqual(resumedRanges, [`bytes 1048576-${file.length - 1}/${file.length}`]);
  assert.deepEqual(result, { caseId, entryId: filing.commandId, documentDigest });
  assert.deepEqual(await submit(), result);
  const compare = { ...common, case: caseId, entry: result.entryId };
  assert.equal((await receiptEvidence('compare', compare)).comparison, 'MATCH');

  await t.test('compares the selected intake attachment independently of later party evidence', async () => {
    const attached = { ...receipt, caseId: randomUUID(), evidenceRefs: [{ kind: 'DOCUMENT', digest: documentDigest }] };
    store.submit(grants[0], Buffer.from(JSON.stringify(cmd('RecordCaseReceipt', attached))));
    const original = store.cases.get(workspaceId, grants[0], attached.caseId);
    const options = { ...common, case: attached.caseId, 'intake-document': documentDigest };
    const matched = await receiptEvidence('compare', options);
    assert.deepEqual(matched, {
      caseId: attached.caseId,
      receiptNumber: original.receiptNumber,
      caseRevision: '1',
      documentDigest,
      suppliedDigest: documentDigest,
      comparison: 'MATCH',
    });
    await assert.rejects(receiptEvidence('compare', { ...options, case: caseId }), /original receipt/);
    await assert.rejects(receiptEvidence('compare', { ...options, entry: result.entryId }), /exactly one/);
    assert.deepEqual(store.cases.get(workspaceId, grants[0], attached.caseId), original);
  });

  const second = {
    ...filing,
    commandId: randomUUID(),
    payload: { ...filing.payload, text: 'Additional clerk note for the same original.' },
  };
  json('filing.json', second);
  await assert.rejects(submit(), /Original verified.*CASE_REVISION_MISMATCH/);
  assert.deepEqual(store.blobs.list(workspaceId, principalId, null, 2), [uploadId]);
  assert.equal(store.entries.getCase(workspaceId, grants[0], caseId).caseRevision, '2');

  const cli = fileURLToPath(new URL('../src/receipt-evidence.mjs', import.meta.url));
  const compareArgs = [cli, 'compare', ...Object.entries(compare).flatMap(([key, value]) => ['--' + key, value])];
  const withExtras = await promisify(execFile)(process.execPath, [
    ...compareArgs,
    'other',
    '--hold',
    'ignored',
    '--command=',
  ]);
  assert.equal(JSON.parse(withExtras.stdout).comparison, 'MATCH');
  write('document', 'another private paper register');
  await assert.rejects(promisify(execFile)(process.execPath, compareArgs), (error) => {
    assert.equal(error.code, 2);
    assert.deepEqual(JSON.parse(error.stdout), {
      ...result,
      suppliedDigest: digest(read('document')),
      comparison: 'DIFFERENT_BYTES',
    });
    return true;
  });
  assert.equal(store.entries.getCase(workspaceId, grants[0], caseId).admissibility, 'UNDECIDED');
  // An archived entry produced by the original account-only format keeps its digest and exact bytes.
  const historicalId = randomUUID();
  const oldSubmission = {
    ...filing,
    commandId: historicalId,
    payload: { ...filing.payload, expectedCaseRevision: '2', text: 'Earlier paper attachment.' },
  };
  const { caseId: oldCase, expectedCaseRevision, ...oldFacts } = oldSubmission.payload;
  const canonical = (value) => Buffer.from(canonicalizeWireJson(Buffer.from(JSON.stringify(value))));
  const oldBytes = canonical({
    workspaceId,
    caseId: oldCase,
    entryId: historicalId,
    recordedByPersonId: principalId,
    enteredAt: receipt.receiptEvidence.recordedAt,
    operation: oldSubmission.operation,
    ...oldFacts,
  });
  const oldDigest = digest(oldBytes);
  const previous = store.entries.getCase(workspaceId, grants[0], caseId);
  assert.equal(previous.caseRevision, expectedCaseRevision);
  assert.equal(previous.enteredByPrincipalId, principalId);
  assert.equal(previous.enteredByPersonId, grants[0].personId);
  assert.notEqual(previous.enteredByPersonId, principalId);
  store.db
    .prepare(
      'INSERT INTO case_entries (workspace,case_id,entry_id,revision,case_digest,operation,facts_digest,record_digest,record_bytes,source_command) VALUES (?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      workspaceId,
      caseId,
      historicalId,
      3,
      digest(canonical({ previousCaseDigest: previous.caseDigest, revision: '3', recordDigest: oldDigest })),
      oldSubmission.operation,
      digest(canonical(oldFacts)),
      oldDigest,
      oldBytes,
      canonical(oldSubmission),
    );
  write('document', file);
  assert.equal((await receiptEvidence('compare', { ...compare, entry: historicalId })).comparison, 'MATCH');
  assert.deepEqual(Buffer.from(store.entries.content(workspaceId, grants[0], oldDigest).chunks[0]), oldBytes);

  const externalSource = Buffer.from('An oral decision recorded by a witness.');
  const sourceDigest = digest(externalSource);
  const external = cmd('RecordExternalDecisionEvidence', {
    caseId,
    documentDigest: sourceDigest,
    claimedDeciders: [randomUUID()],
    claimedDecisionTime: {
      occurredAt: null,
      recordedAt: new Date().toISOString(),
      basis: 'UNKNOWN',
      uncertaintyMs: null,
      evidenceRefs: [],
    },
    summary: 'The witness recalled that the request was deferred.',
  });
  const narrowScope = { ...receipt.scope, coverage: 'EVENTS', eventIds: [randomUUID()] };
  const unrelated = {
    uploadId: randomUUID(),
    expectedSize: String(externalSource.length),
    expectedDigest: sourceDigest,
    scope: narrowScope,
    mediaType: 'text/plain',
  };
  store.blobs.begin(workspaceId, principalId, unrelated, external.expiresAt);
  store.blobs.put(workspaceId, principalId, unrelated.uploadId, 0, externalSource.length, externalSource);
  store.blobs.complete(workspaceId, principalId, unrelated);
  assert.throws(() => store.blobs.content(workspaceId, principalId, sourceDigest, receipt.scope), {
    code: 'NOT_FOUND',
  });
  write('document', externalSource);
  json('external.json', external);
  const externalOptions = { ...common, command: join(dir, 'external.json') };
  const externalArgs = [
    cli,
    'submit',
    ...Object.entries(externalOptions).flatMap(([key, value]) => ['--' + key, value]),
  ];
  const externalResult = JSON.parse((await promisify(execFile)(process.execPath, externalArgs)).stdout);
  assert.equal(externalResult.documentDigest, sourceDigest);
  assert.deepEqual(
    await receiptEvidence('submit', { ...externalOptions, case: '', entry: '', upload: 'ignored' }),
    externalResult,
  );
  assert.deepEqual(await receiptEvidence('submit', externalOptions), externalResult);
  const evidence = store.entries.get(workspaceId, grants[0], externalResult.entryId);
  assert.equal(evidence.state, 'UNVERIFIED_EXTERNAL_FACT');
  assert.equal(store.entries.getCase(workspaceId, grants[0], caseId).decisionHeadId, null);
  assert.equal(
    (await receiptEvidence('compare', { ...common, case: caseId, entry: externalResult.entryId })).comparison,
    'MATCH',
  );
  write('document', 'Different witness report.');
  assert.equal(
    (await receiptEvidence('compare', { ...common, case: caseId, entry: externalResult.entryId })).comparison,
    'DIFFERENT_BYTES',
  );
  write('document', file);

  const otherCase = { ...receipt, caseId: randomUUID() };
  store.submit(grants[0], Buffer.from(JSON.stringify(cmd('RecordCaseReceipt', otherCase))));
  await assert.rejects(receiptEvidence('compare', { ...compare, case: otherCase.caseId }), /for this case/);
  // The clerk compares the recording clocks of two receipts filed on this Node.
  const interval = await receiptEvidence('clock-interval', {
    clerk: common.clerk,
    'from-case': caseId,
    'to-case': otherCase.caseId,
    'max-drift-ms': '1000',
  });
  assert.deepEqual(
    [interval.from.caseId, interval.to.caseId, interval.allowedDriftMs, interval.state],
    [caseId, otherCase.caseId, '1000', 'SAME_EPOCH'],
  );

  const verifyVenueMedia = await fileVenueMedia({ dir, common, cmd, receipt });
  await t.test('separate editions delivered on media remain private reference documents', verifyVenueMedia);

  const stopped = once(server, 'close');
  server.close();
  await stopped;
  store.close();
  store = null;
  config.mode = 'RECOVERY';
  config.profileId = randomUUID();
  certificates(dir);
  for (const grant of grants) grant.certificateFingerprint256 = new X509Certificate(read('client.pem')).fingerprint256;
  json('grants.json', grants);
  await start();
  for (const { permission } of grants) {
    const filename = permission + '.json';
    json(filename, {
      ...JSON.parse(read(filename)),
      certificateFile: 'client.pem',
      origin: 'https://127.0.0.1:' + server.address().port,
    });
  }
  write('document', file);
  await assert.rejects(receiptEvidence('compare', compare), /TLS public key/);
  pinProfiles(serverKey());
  assert.equal((await receiptEvidence('compare', compare)).comparison, 'MATCH');
  await t.test('both reference editions remain readable in recovery', verifyVenueMedia);
  await assert.rejects(submit(), /not granted/);
  json('grants.json', [grants[0]]);
  await assert.rejects(receiptEvidence('compare', compare), /HTTP 403/);
});

// The two desk actions below run against a stub office (support/stub-office.mjs) that answers what each reads.
const stub = await startStubOffice();
after(() => stub.close());

test('clock-interval returns the comparison of two filed receipts at the requested tolerance', async () => {
  stub.reset();
  // The comparison is read in any mode, and its state is not judged here.
  const clerk = stub.enroll('clerk', { mode: 'RECOVERY' }).file;
  const fromId = randomUUID(),
    toId = randomUUID();
  const path = `resources/cases/${fromId}/recording-clock?until=${toId}&maxDriftMs=250`;
  const clock = (caseId, fields = {}) =>
    wireSample('ReceiptRecordingClock', { workspaceId: stub.workspaceId, meetId: stub.meetId, caseId, ...fields });
  const interval = (fields = {}) =>
    wireSample('ReceiptClockInterval', {
      from: clock(fromId),
      to: clock(toId),
      allowedDriftMs: '250',
      state: 'CLOCK_EPOCH_CHANGED',
      elapsedNs: null,
      ...fields,
    });
  const options = { clerk, 'from-case': fromId, 'to-case': toId, 'max-drift-ms': '250' };
  const report = interval();
  stub.reply(path, report);
  assert.deepEqual(await receiptEvidence('clock-interval', options), report);
  assert.deepEqual(stub.sent(), ['GET capabilities', 'GET ' + path]);
  const cli = fileURLToPath(new URL('../src/receipt-evidence.mjs', import.meta.url));
  const args = [
    cli,
    'clock-interval',
    'ignored',
    ...Object.entries(options).flatMap(([key, value]) => ['--' + key, value]),
  ];
  await assert.rejects(promisify(execFile)(process.execPath, args), (error) => {
    assert.equal(error.code, 2);
    assert.deepEqual(JSON.parse(error.stdout), report);
    return true;
  });
  for (const reply of [
    interval({ from: clock(randomUUID()) }),
    interval({ to: clock(randomUUID()) }),
    interval({ allowedDriftMs: '251' }),
    interval({ from: clock(fromId, { meetId: randomUUID() }) }),
    interval({ to: clock(toId, { workspaceId: randomUUID() }) }),
  ]) {
    stub.reply(path, reply);
    await assert.rejects(receiptEvidence('clock-interval', options), {
      message: 'The returned comparison belongs to a different filing or tolerance.',
    });
  }

  // The options are checked before the enrollment is opened: exactly these four, each with a value.
  stub.reset();
  const absent = { ...options, clerk: join(stub.dir, 'absent.json') };
  const usage = { message: 'Use clock-interval with --clerk, --from-case, --to-case and --max-drift-ms.' };
  for (const changed of [
    { 'max-drift-ms': undefined },
    { 'max-drift-ms': '' },
    { submitter: clerk },
    { case: undefined },
  ])
    await assert.rejects(receiptEvidence('clock-interval', { ...absent, ...changed }), usage);
  const { 'to-case': _to, ...three } = absent;
  await assert.rejects(receiptEvidence('clock-interval', three), usage);
  for (const [changed, message] of [
    [{ 'from-case': 'case-1' }, 'Invalid Id.'],
    [{ 'to-case': 'case-2' }, 'Invalid Id.'],
    [{ 'max-drift-ms': '-1' }, 'Invalid Counter.'],
    [{ 'max-drift-ms': '1.5' }, 'Invalid Counter.'],
  ])
    await assert.rejects(receiptEvidence('clock-interval', { ...absent, ...changed }), { message });
  assert.deepEqual(stub.sent(), []);
});

test('check-schedule reviews the timetable document of the original schedule variation receipt', async () => {
  stub.reset();
  // The clerk and the evidence submitter are two grants of one person; neither needs a command or an active Node.
  const clerk = stub.enroll('clerk', { mode: 'REPLAY' });
  const submitter = stub.enroll('submitter', { mode: 'REPLAY', principalId: clerk.principalId }).file;
  const caseId = randomUUID(),
    person = randomUUID();
  const events = [randomUUID(), randomUUID()];
  const slot = (eventId, start, end) => ({
    personId: person,
    eventId,
    startsAt: `2026-12-20T${start}:00Z`,
    endsAt: `2026-12-20T${end}:00Z`,
  });
  const timetable = (meetId = stub.meetId) =>
    Buffer.from(
      JSON.stringify({
        meetId,
        scheduleRevision: '3',
        slots: [slot(events[0], '09:00', '10:00'), slot(events[1], '09:30', '11:00')],
      }),
    );
  const filed = timetable();
  const intake = digest(filed);
  const receipt = (fields = {}) =>
    wireSample('ProcedureCase', {
      caseId,
      scope: { meetId: stub.meetId, coverage: 'EVENTS', eventIds: events },
      caseKind: 'SCHEDULE_VARIATION',
      caseRevision: '1',
      evidenceRefs: [{ kind: 'DOCUMENT', digest: intake }],
      enteredByPrincipalId: clerk.principalId,
      ...fields,
    });
  const casePath = `resources/cases/${caseId}?revision=1`;
  const blobPath = `blobs/${intake}/cases/${caseId}`;
  const original = receipt();
  stub.reply(casePath, original);
  stub.reply(blobPath, filed);
  const options = { clerk: clerk.file, submitter, case: caseId, 'intake-document': intake };
  const reviewed = {
    caseId,
    receiptNumber: original.receiptNumber,
    documentDigest: intake,
    meetId: stub.meetId,
    scheduleRevision: '3',
    state: 'OFFICIAL_REVIEW_REQUIRED',
    conflicts: [{ personId: person, slots: [slot(events[0], '09:00', '10:00'), slot(events[1], '09:30', '11:00')] }],
  };
  assert.deepEqual(await receiptEvidence('check-schedule', options), reviewed);
  assert.deepEqual(stub.sent(), ['GET capabilities', 'GET capabilities', 'GET ' + casePath, 'GET ' + blobPath]);
  assert.deepEqual(
    await receiptEvidence('check-schedule', { ...options, entry: '', file: '', command: '', hold: 'ignored' }),
    reviewed,
  );
  // A receipt from before clerk accounts names the clerk as its entering person.
  const { enteredByPrincipalId: _principal, ...legacy } = { ...original, enteredByPersonId: clerk.principalId };
  stub.reply(casePath, legacy);
  assert.deepEqual(await receiptEvidence('check-schedule', options), reviewed);

  const refuse = async (reply, message) => {
    stub.reset();
    stub.reply(casePath, reply);
    stub.reply(blobPath, filed);
    await assert.rejects(receiptEvidence('check-schedule', options), { message });
    return stub.sent();
  };
  const outside = 'The receipt is outside this desk.';
  for (const reply of [
    receipt({ caseId: randomUUID() }),
    receipt({ scope: { meetId: randomUUID(), coverage: 'MEET', eventIds: [] } }),
    receipt({ enteredByPrincipalId: randomUUID() }),
  ])
    await refuse(reply, outside);
  const select = 'Select a timetable document on the original schedule variation receipt.';
  for (const reply of [
    receipt({ caseKind: 'GENERAL_PROTEST' }),
    receipt({ caseRevision: '2' }),
    receipt({ evidenceRefs: [{ kind: 'DOCUMENT', digest: digest('another document') }] }),
    receipt({ evidenceRefs: [{ kind: 'SIGNED_MINUTES', digest: intake }] }),
  ])
    assert.deepEqual(await refuse(reply, select), ['GET capabilities', 'GET capabilities', 'GET ' + casePath]);
  // The filed document is read as the submitter and reviewed against the receipt's scope.
  const elsewhere = timetable(randomUUID());
  stub.reset();
  stub.reply(casePath, receipt({ evidenceRefs: [{ kind: 'DOCUMENT', digest: digest(elsewhere) }] }));
  stub.reply(`blobs/${digest(elsewhere)}/cases/${caseId}`, elsewhere);
  await assert.rejects(receiptEvidence('check-schedule', { ...options, 'intake-document': digest(elsewhere) }), {
    message: 'The filed timetable requires its meet or event receipt scope.',
  });
  stub.reply(`blobs/${digest(elsewhere)}/cases/${caseId}`, filed);
  await assert.rejects(receiptEvidence('check-schedule', { ...options, 'intake-document': digest(elsewhere) }), {
    message: 'Archived bytes failed digest verification.',
  });

  // The options, the document digest and the pairing of the grants are checked before anything is read.
  stub.reset();
  const usage = { message: 'Use check-schedule with --clerk, --submitter, --case and --intake-document.' };
  for (const changed of [
    { clerk: undefined },
    { submitter: undefined },
    { case: undefined },
    { 'intake-document': undefined },
    { entry: randomUUID() },
    { file: join(stub.dir, 'document') },
    { command: join(stub.dir, 'command.json') },
  ])
    await assert.rejects(receiptEvidence('check-schedule', { ...options, ...changed }), usage);
  // The digest is checked before the enrollments are opened.
  await assert.rejects(
    receiptEvidence('check-schedule', {
      ...options,
      clerk: join(stub.dir, 'absent.json'),
      'intake-document': 'sha256:0',
    }),
    { message: 'Invalid Digest.' },
  );
  const pairing = { message: 'Both grants must belong to the same Node, workspace, meet and person.' };
  for (const other of [stub.enroll('submitter'), stub.enroll('submitter', { meetId: randomUUID() })]) {
    await assert.rejects(receiptEvidence('check-schedule', { ...options, submitter: other.file }), pairing);
    // The case ID is checked after the grants are paired.
    await assert.rejects(
      receiptEvidence('check-schedule', { ...options, submitter: other.file, case: 'case' }),
      pairing,
    );
  }
  await assert.rejects(receiptEvidence('check-schedule', { ...options, case: 'case' }), { message: 'Invalid Id.' });
  assert.deepEqual(stub.sent(), []);
});

test('receipt actions distinguish missing options from empty strings before opening grants', async () => {
  const common = { clerk: 'clerk', submitter: 'submitter', file: 'file' };
  const usage = 'Use submit or compare with --clerk, --submitter and --file.';
  const submit = 'Submit requires the reviewed --command file.';
  const compare = 'Compare requires --case and exactly one of --entry or --intake-document.';
  for (const [action, options, message] of [
    ['unknown', common, usage],
    ['constructor', common, usage],
    ['submit', { ...common, file: '' }, usage],
    ['submit', { ...common, command: 'cmd', 'intake-document': '' }, submit],
    ['compare', { ...common, case: 'c', entry: 'e', 'intake-document': '' }, compare],
    ['compare', { ...common, case: 'c', 'intake-document': '' }, 'Invalid Digest.'],
    ['inspect-hold', { custodian: 'c', case: 'bad', hold: 'h', upload: 'u', ...common }, 'Invalid Id.'],
  ])
    await assert.rejects(receiptEvidence(action, options), { message });
});
