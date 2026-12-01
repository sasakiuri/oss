// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyReferralHearing } from './support/referral-hearing.mjs';
import { certificates } from './support/certificates.mjs';
import { authorityPayloadDigest } from '../src/authority-registry.mjs';
import { startNode } from '../src/main.mjs';
import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

const sha = (data) => createHash('sha256').update(data).digest('hex');

test('HTTPS enrollment, atomic submissions, private reads, restart and recovery', async (t) => {
  const root = fileURLToPath(new URL('../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'saika-node-test-'));
  let server;
  t.after(async () => {
    if (server?.listening) {
      const stopped = once(server, 'close');
      server.close();
      await stopped;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  certificates(dir);
  const read = (name) => readFileSync(join(dir, name));
  const token = randomBytes(32).toString('hex');
  const workspaceId = randomUUID(),
    meetId = randomUUID();
  const filename = join(dir, 'node.json');
  const config = {
    workspaceId,
    meetId,
    profileId: randomUUID(),
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    mode: 'ACTIVE',
    ca: 'ca.pem',
    key: 'server.key',
    cert: 'server.pem',
    host: '127.0.0.1',
    port: 0,
    database: 'test.db',
    grants: 'grants.json',
    authorityApprovals: 'approvals.json',
    blobQuotaBytes: 1024,
    uploadLifetimeMs: 600000,
  };
  const start = async (mode) => {
    writeFileSync(filename, JSON.stringify({ ...config, mode }));
    server = startNode(filename);
    await once(server, 'listening');
  };
  const stop = async () => {
    const stopped = once(server, 'close');
    server.close();
    await stopped;
  };
  const grant = {
    workspaceId,
    meetId,
    principalId: randomUUID(),
    tokenSha256: sha(token),
    certificateFingerprint256: new X509Certificate(read('client.pem')).fingerprint256,
    permission: 'evidence-submitter',
    validFrom: new Date(Date.now() - 1000).toISOString(),
    validUntil: new Date(Date.now() + 600000).toISOString(),
  };
  const saveGrants = (...items) => writeFileSync(join(dir, 'grants.json'), JSON.stringify(items));
  saveGrants(grant);
  await start('ACTIVE');
  function call(method, path, body, headers = {}, cert = true) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          agent: false,
          method,
          hostname: '127.0.0.1',
          port: server.address().port,
          path: '/api/v3' + path,
          ca: read('ca.pem'),
          ...(cert ? { key: read('client.key'), cert: read('client.pem') } : {}),
          headers: { authorization: 'Bearer ' + token, ...headers },
        },
        (res) => {
          const data = [];
          res.on('data', (chunk) => data.push(chunk));
          res.on('end', () => {
            const bytes = Buffer.concat(data);
            resolve({
              status: res.statusCode,
              body: res.headers['content-type'] === 'application/json' ? JSON.parse(bytes) : bytes,
            });
          });
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }
  const send = (cmd) => call('POST', '/commands', JSON.stringify(cmd), { 'content-type': 'application/json' });
  const command = (operation, payload) => ({
    schemaVersion: '3.0',
    operation,
    commandId: randomUUID(),
    targetId: randomUUID(),
    workspaceId,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    payload,
  });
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
  const filing = command('RecordCaseReceipt', fixture);
  const received = await send(filing);
  assert.equal(received.status, 200, JSON.stringify(received.body));
  assert.equal(received.body.resultRef.kind, 'cases');
  const record = (await call('GET', '/resources/cases/' + fixture.caseId)).body;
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
  const approve = (...pins) => writeFileSync(join(dir, 'approvals.json'), JSON.stringify(pins));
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
  let handover;
  await t.test('individual ruling, panel challenge, appeal, handover and manual reconciliation over mTLS', async () => {
    handover = await verifyReferralHearing({ call, command, send, grant, saveGrants, approve, refs, config });
  });
  saveGrants(grant);
  await stop();
  await start('RECOVERY');
  saveGrants(handover.official);
  const recovered = await call('GET', '/resources/cases/' + handover.caseId + '?deskActions=1');
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.closureRecord.closure, 'REFERRED');
  assert.deepEqual(recovered.body.relatedCaseIds, []);
  assert.equal(recovered.body.deskActions.canCloseHandover, false);
  saveGrants(grant);
  assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, []);
  assert.equal((await send(final)).body.code, 'CAPABILITY_UNAVAILABLE');
  assert.equal((await chunk(content, 'bytes 0-5/6')).status, 503);
  assert.deepEqual((await call('GET', '/blobs/' + digest)).body, content);
  saveGrants();
  assert.equal((await call('GET', '/blobs/' + digest)).status, 403);
});
