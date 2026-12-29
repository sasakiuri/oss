// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { readVenueConfig } from '../src/venue-sync/wire.mjs';

import { certificates, issueCertificate } from './support/certificates.mjs';
import { testDirectory } from './support/work-dir.mjs';

test('venue enrollment without a broker connection', async (t) => {
  const dir = testDirectory(t, 'venue-config');
  const file = join(dir, 'venue.json');
  const ids = { nodeId: randomUUID(), workspaceId: randomUUID(), meetId: randomUUID() };
  const peer = { nodeId: randomUUID(), storeEpoch: randomUUID(), publicKeyFile: 'peer.pub' };
  const direction = { sendCaseRegister: true, receiveCaseRegister: false };
  const participant = { ...peer, ...direction };
  const config = {
    ...ids,
    storeEpoch: randomUUID(),
    previousStoreEpoch: randomUUID(),
    broker: 'wss://venue.example/mqtt',
    signingKeyFile: 'sign.key',
    certificateFile: ids.nodeId + '.pem',
    keyFile: ids.nodeId + '.key',
    caFile: 'ca.pem',
    peers: [participant],
  };
  const read = (changes = {}, simulator = false) => {
    writeFileSync(file, JSON.stringify({ ...config, ...changes }));
    return readVenueConfig(file, ids, simulator);
  };

  await t.test('checks the meet and the endpoint before trying to open credentials', () => {
    assert.throws(() => read({ meetId: randomUUID(), broker: '' }), /another workspace or meet/);
    assert.throws(() => read({ broker: 'mqtts://venue.example/path' }), /broker/);
  });

  const { privateKey } = generateKeyPairSync('ed25519');
  const { publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(join(dir, 'sign.key'), privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  writeFileSync(join(dir, 'peer.pub'), publicKey.export({ format: 'pem', type: 'spki' }));
  certificates(dir);
  issueCertificate(dir, ids.nodeId, 'client');

  await t.test('preserves store epochs, directions and the default capability flags', () => {
    const { self, peers, broker } = read();
    assert.equal(broker, config.broker);
    assert.equal(self.previousEpoch, config.previousStoreEpoch);
    const registered = peers.get(peer.nodeId);
    assert.ok(registered);
    assert.equal(registered.epoch, peer.storeEpoch);
    assert.equal(registered.send, true);
    assert.equal(registered.receive, false);
    assert.equal(registered.liveCaseNotices, false);
    assert.equal(registered.batchCaseRegister, false);
  });

  await t.test('rejects ambiguous registrations and unsupported capability combinations', () => {
    assert.throws(() => read({ peers: [] }), /1 to 128/);
    assert.throws(() => read({ peers: [participant, { ...participant, nodeId: randomUUID() }] }), /ambiguous/);
    assert.throws(() => read({ peers: [{ ...participant, liveCaseNotices: true }] }), /ambiguous/);
    const upgraded = { ...participant, liveCaseNotices: true, batchCaseRegister: true };
    assert.equal(read({ peers: [upgraded] }).peers.get(peer.nodeId)?.liveCaseNotices, true);
  });

  await t.test('requires a local identity match before reading the peer list', () => {
    assert.throws(() => read({ nodeId: randomUUID(), peers: [null] }), /Node identity/);
    assert.throws(() => read({ certificateFile: 'client.pem', keyFile: 'client.key' }), /configured node/);
  });

  await t.test('enrolls exactly one direction for the simulator and keeps register settings separate', () => {
    const receiver = { ...peer, receiveSimulatorSamples: true, sendSimulatorSamples: false };
    const venue = read({ peers: [receiver] }, true);
    const registered = venue.peers.get(peer.nodeId);
    assert.ok(registered);
    assert.equal(registered.send, false);
    assert.equal(registered.receive, true);
    assert.throws(() => read({ peers: [receiver, receiver] }, true), /one capture/);
    assert.throws(() => read({ peers: [{ ...receiver, ...direction }] }, true), /one direction/);
    assert.throws(() => read({ peers: [{ ...receiver, sendSimulatorSamples: true }] }, true), /one direction/);
  });
});
