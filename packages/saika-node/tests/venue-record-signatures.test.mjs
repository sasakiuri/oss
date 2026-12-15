// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { readVenueRecordKeys } from '../src/venue-record-signatures.mjs';

test('issued orders and archived editions bind their issuer, owner generation, register and original manifest', (t) => {
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, 'record-signers-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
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
