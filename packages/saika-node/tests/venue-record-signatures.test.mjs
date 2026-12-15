// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { canonicalWireValue } from '@sasakiuri/saika-protocol/v3/json';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { readVenueRecordKeys } from '../src/records/results/venue-record-signatures.mjs';

import { looseBits, unpadded } from './support/signature-text.mjs';
import { testDirectory } from './support/work-dir.mjs';

test('issued orders and archived editions bind their issuer, owner generation, register and original manifest', (t) => {
  const directory = testDirectory(t, 'record-signers');
  const id = randomUUID;
  function identity() {
    const pair = generateKeyPairSync('ed25519'),
      node = { nodeId: id(), epoch: id() };
    writeFileSync(join(directory, node.nodeId + '.pub'), pair.publicKey.export({ type: 'spki', format: 'pem' }));
    writeFileSync(join(directory, node.nodeId + '.key'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
    });
    return node;
  }
  const peer = (n) => ({ ...n, publicKeyFile: n.nodeId + '.pub' });
  const load = (n, exchange) =>
    readVenueRecordKeys(directory, {
      nodeId: n.nodeId,
      ownerEpoch: n.epoch,
      venueRecordExchange: { signingKeyFile: n.nodeId + '.key', ...exchange },
    });
  const office = identity(),
    owner = identity(),
    replacement = identity();
  const issuer = load(office, { owners: [peer(owner)] }),
    venue = load(owner, { issuer: peer(office) });
  const workspaceId = id(),
    meetId = id(),
    entryId = id(),
    scopeId = id(),
    venueId = id(),
    sourceEpoch = id();
  const input = {
    entryId,
    effectId: id(),
    scopeId,
    venueId,
    sourceEpoch,
    resultOwner: owner,
    submissionId: id(),
    resultRevisionId: id(),
    ruleManifestDigest: digest('archive'),
  };
  const order = issuer.issue({
    workspaceId,
    meetId,
    decisionId: id(),
    decisionRevision: '1',
    targetSetDigest: digest([entryId]),
    proposalDigest: digest('issued proposal'),
    input,
    expectedRevision: '1',
    status: 'DNS',
  });
  assert.equal(venue.verifyOrder(order).status, 'DNS');
  // Orders and attestations read their base64url signature exactly.
  assert.throws(() => venue.verifyOrder({ ...order, signature: looseBits(order.signature) }), {
    code: 'VENUE_RECORD_SIGNATURE_INVALID',
  });
  assert.throws(() => venue.verifyOrder({ ...order, status: 'DSQ' }), { code: 'VENUE_RECORD_SIGNATURE_INVALID' });
  assert.throws(() => venue.verifyOrder({ ...order, issuer: { ...office, epoch: id() } }), {
    code: 'ENTRY_ORDER_ISSUER_MISMATCH',
  });
  assert.throws(() => venue.verifyOrder({ ...order, input: { ...input, resultOwner: replacement } }), {
    code: 'ENTRY_ORDER_ISSUER_MISMATCH',
  });
  const original = venue.verifyOrder(order);
  const successor = issuer.issue({
    ...original,
    decisionId: id(),
    decisionRevision: '2',
    priorDecisions: [{ decisionId: order.decisionId, proposalDigest: order.proposalDigest }],
    proposalDigest: digest('reconsidered proposal'),
  });
  assert.deepEqual(venue.verifyOrder(successor).priorDecisions, successor.priorDecisions);
  const { priorDecisions, ...missingHistory } = successor;
  assert.throws(() => venue.verifyOrder(missingHistory), { code: 'VENUE_RECORD_SIGNATURE_INVALID' });
  assert.throws(
    () => venue.verifyOrder({ ...successor, priorDecisions: [{ ...priorDecisions[0], decisionId: id() }] }),
    {
      code: 'VENUE_RECORD_SIGNATURE_INVALID',
    },
  );
  const record = {
    workspaceId,
    meetId,
    scopeId,
    venueId,
    sourceEpoch,
    resultOwner: owner,
    submissionId: id(),
    sourceRevision: '2',
    previousSubmissionId: input.submissionId,
    manifestDigest: digest('corrected edition'),
    registerDigest: digest('register'),
    confirmedByPersonId: id(),
    appointmentId: id(),
    appointmentGeneration: '0',
    receivedAt: new Date().toISOString(),
  };
  const seal = venue.attest(record);
  issuer.verifyEdition(seal, record);
  assert.throws(() => issuer.verifyEdition(null, record), { code: 'VENUE_OWNER_ATTESTATION_REQUIRED' });
  assert.throws(() => issuer.verifyEdition(seal, { ...record, manifestDigest: digest('other edition') }), {
    code: 'VENUE_OWNER_ATTESTATION_MISMATCH',
  });
  assert.throws(() => issuer.verifyEdition({ ...seal, confirmedByPersonId: id() }, record), {
    code: 'VENUE_RECORD_SIGNATURE_INVALID',
  });
  assert.throws(() => issuer.verifyEdition({ ...seal, signature: looseBits(seal.signature) }, record), {
    code: 'VENUE_RECORD_SIGNATURE_INVALID',
  });
  assert.throws(() => venue.attest({ ...record, resultOwner: office }), { code: 'VENUE_OWNER_ATTESTATION_MISMATCH' });
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE venue_record_keys(node TEXT,epoch TEXT,spki TEXT,PRIMARY KEY(node,epoch))');
  issuer.bind(db);
  issuer.bind(db);
  const changed = { ...peer(owner), publicKeyFile: peer(replacement).publicKeyFile };
  assert.throws(() => load(office, { owners: [changed] }).bind(db), /different signing key/);
  load(office, { owners: [{ ...changed, epoch: id() }] }).bind(db);
});

test('a source index is signed in base64 by its enrolled route and read exactly', (t) => {
  const directory = testDirectory(t, 'source-index-signers');
  const pair = generateKeyPairSync('ed25519');
  const office = { nodeId: randomUUID(), epoch: randomUUID() },
    route = { nodeId: randomUUID(), epoch: randomUUID() };
  writeFileSync(join(directory, 'office.key'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const routePair = generateKeyPairSync('ed25519');
  writeFileSync(join(directory, 'route.pub'), routePair.publicKey.export({ type: 'spki', format: 'pem' }));
  const keys = readVenueRecordKeys(directory, {
    nodeId: office.nodeId,
    ownerEpoch: office.epoch,
    venueRecordExchange: { signingKeyFile: 'office.key', owners: [{ ...route, publicKeyFile: 'route.pub' }] },
  });
  const document = { routeId: route.nodeId, routeEpoch: route.epoch, documentDigest: digest('original') };
  const framed = canonicalWireValue({ domain: 'saika.archived-results.v1/ArchivedSourceIndex', value: document });
  const signature = sign(null, framed, routePair.privateKey).toString('base64');
  keys.verifySourceIndex({ document, signature });
  const invalid = { code: 'ARCHIVE_SOURCE_INDEX_SIGNATURE_INVALID' };
  assert.throws(() => keys.verifySourceIndex({ document, signature: unpadded(signature) }), invalid);
  assert.throws(
    () => keys.verifySourceIndex({ document, signature: Buffer.from(signature, 'base64').toString('base64url') }),
    invalid,
  );
  const other = sign(null, framed, createPrivateKey(readFileSync(join(directory, 'office.key')))).toString('base64');
  assert.throws(() => keys.verifySourceIndex({ document, signature: other }), invalid);
  assert.throws(() => keys.verifySourceIndex({ document: { ...document, routeEpoch: randomUUID() }, signature }), {
    code: 'ARCHIVE_SOURCE_INDEX_AUTHORITY_REQUIRED',
  });
});
