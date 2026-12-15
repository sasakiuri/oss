// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { serverIdentityOptions } from '@sasakiuri/saika-protocol/v3-node/tls-identity';

import { NodeStore } from '../src/node-store.mjs';
import { receiptEvidence } from '../src/receipt-evidence.mjs';
import { createNodeServer } from '../src/server.mjs';

import { certificates } from './support/certificates.mjs';
import { renewDuringUpload } from './support/office-credential-renewal.mjs';
import { fileVenueMedia } from './support/venue-media-reference.mjs';

const digest = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

test('preserve and reconcile private paper records against a selected receipt over mTLS', async (t) => {
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'saika-receipt-evidence-'));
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
