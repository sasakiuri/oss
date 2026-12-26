// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Characterizes `archive.mjs compare-origin` as an operator runs it on the archives of a sending office and an
// independent receiver of its case markers (see venue-sync.test.mjs for the function-level cases).
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { NodeStore } from '../src/app/node-store.mjs';
import { archivedCoverage } from '../src/records/archive/archive-protection.mjs';
import { inspectArchive } from '../src/records/archive/archive-snapshot.mjs';
import { VenueExchange } from '../src/venue-sync/exchange.mjs';

import { archiveLedger, runArchive } from './support/archive-cli.mjs';
import { testDirectory } from './support/work-dir.mjs';

const keys = (/** @type {object} */ value) => Object.keys(value).sort();

function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    id: randomUUID(),
    epoch: randomUUID(),
    privateKey,
    publicKey,
    keyFingerprint: createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  };
}

/**
 * Two office ledgers, A sending its case markers to B. The receiver is archived before and after one marker is
 * delivered, the sender after filing it.
 */
async function originArchives(t) {
  /** @type {NodeStore[]} */
  const stores = [];
  t.after(() => stores.forEach((store) => store.close()));
  const dir = testDirectory(t, 'origin-cli');
  const A = identity(),
    B = identity();
  const receipt = structuredClone(fixtures.find((f) => f.operation === 'RecordCaseReceipt').value);
  const { workspaceId } = receipt,
    meetId = receipt.payload.scope.meetId;
  for (const [i, self] of [A, B].entries()) {
    const peer = i ? A : B;
    stores.push(
      new NodeStore({
        database: join(dir, i ? 'b.sqlite' : 'a.sqlite'),
        workspaceId,
        meetId,
        mode: 'ACTIVE',
        blobQuotaBytes: 1024,
        venueSync: {
          workspaceId,
          meetId,
          self,
          privateKey: self.privateKey,
          peers: new Map([[peer.id, { ...peer, send: !i, receive: !!i }]]),
        },
      }),
    );
  }
  const clerk = { workspaceId, meetId, principalId: randomUUID(), permission: 'case-clerk' };
  Object.assign(receipt, { commandId: randomUUID(), expiresAt: new Date(Date.now() + 100_000).toISOString() });
  stores[0].submit(clerk, Buffer.from(JSON.stringify(receipt)));
  const early = await archiveLedger(stores[1].config.database, dir, 'early-receiver');

  // Deliver the marker over an in-process exchange: handshake, then one record and its receipt.
  /** @type {{ i: number, channel: string, bytes: Buffer }[]} */
  const frames = [];
  const exchanges = stores.map(
    (store, i) =>
      new VenueExchange(
        store.venue,
        (frame) => frames.push({ i, ...frame }),
        () => Date.now(),
      ),
  );
  exchanges[0].tick();
  for (const kind of ['hello', 'challenge', 'proof', 'accept', 'record', 'receipt']) {
    const frame = frames.shift();
    assert.equal(frame?.channel.split('/').at(-1), kind);
    exchanges[1 - frame.i].receive(frame.channel, frame.bytes, { qos: 1, retain: false });
  }
  const sender = await archiveLedger(stores[0].config.database, dir, 'sender');
  const receiver = await archiveLedger(stores[1].config.database, dir, 'receiver');
  const originKey = join(dir, 'origin.pem');
  writeFileSync(originKey, A.publicKey.export({ type: 'spki', format: 'pem' }));
  return { A, B, sender, receiver, early, originKey };
}

test('the protection receipt covers retained cases and the received prefix of each stream', async (t) => {
  const { sender, early, receiver, A } = await originArchives(t);
  const coverage = async (archive) => (await inspectArchive(archive.path, archive.sha256, archivedCoverage)).report;
  const filed = await coverage(sender);
  assert.equal(filed.cases.count, 1);
  assert.ok(filed.cases.firstReceipt);
  assert.equal(filed.cases.lastReceipt, filed.cases.firstReceipt);
  for (const [archive, through] of [
    [early, '0'],
    [receiver, '1'],
  ]) {
    const { cases, streams } = await coverage(archive);
    assert.deepEqual({ ...cases }, { count: 0, firstReceipt: null, lastReceipt: null });
    const origin = streams.find((stream) => stream.node === A.id && stream.epoch === A.epoch);
    assert.equal(origin.persistedThrough, through);
    assert.equal(origin.highestStoredSeq, through);
  }
});

test('compare-origin exits 0 on matching markers and 2 when the receiver is behind', async (t) => {
  const world = await originArchives(t);
  const compare = (/** @type {{ path: string, sha256: string }} */ left, right, ...extra) =>
    runArchive(
      'compare-origin',
      left.path,
      right.path,
      '--origin',
      world.A.id,
      '--epoch',
      world.A.epoch,
      '--sha256',
      left.sha256,
      '--other-sha256',
      right.sha256,
      ...extra,
    );

  const match = await compare(world.sender, world.receiver);
  assert.equal(match.status, 0, match.stderr);
  assert.equal(match.stderr, '');
  // No archivedAt: each side names its own archive digest. `remaining` is absent on a match.
  assert.deepEqual(keys(match.output), [
    'commonThrough',
    'originEpoch',
    'originNodeId',
    'receiver',
    'sender',
    'sourceStreamId',
    'state',
  ]);
  assert.equal(match.output.state, 'MATCH');
  assert.equal(match.output.originNodeId, world.A.id);
  assert.equal(match.output.originEpoch, world.A.epoch);
  assert.equal(match.output.commonThrough, '1');
  assert.deepEqual(keys(match.output.sender), [
    'archiveSha256',
    'comparedThrough',
    'contiguousThrough',
    'highestStored',
    'identity',
    'keyFingerprint',
    'prefixSha256',
    'sourceStreamId',
  ]);
  assert.equal(match.output.sender.archiveSha256, world.sender.sha256);
  assert.equal(match.output.receiver.archiveSha256, world.receiver.sha256);
  assert.equal(match.output.sender.identity.nodeId, world.A.id);
  assert.equal(match.output.receiver.identity.nodeId, world.B.id);
  assert.equal(match.output.sender.keyFingerprint, world.A.keyFingerprint);

  // With the origin's public key the receiver's signed frames are verified as well.
  const signed = await compare(world.sender, world.receiver, '--origin-key', world.originKey);
  assert.equal(signed.status, 0, signed.stderr);
  assert.equal(signed.output.receiver.verifiedReceivedMarkers, '1');
  assert.equal(signed.output.sender.verifiedReceivedMarkers, undefined);

  const behind = await compare(world.sender, world.early);
  assert.equal(behind.status, 2, behind.stderr);
  assert.deepEqual(keys(behind.output), [...keys(match.output), 'remaining'].sort());
  assert.equal(behind.output.state, 'SENDER_HAS_LATER_MARKERS');
  assert.equal(behind.output.commonThrough, '0');
  assert.deepEqual(behind.output.remaining, { first: '1', last: '1' });

  const swapped = await compare(world.receiver, world.sender);
  assert.equal(swapped.status, 1);
  assert.equal(swapped.stdout, '');
  assert.equal(swapped.stderr, 'Provide the sender archive first and the independent receiver archive second.');

  // The origin is named by both options; a missing epoch is refused as an invalid ID.
  const unnamed = await runArchive('compare-origin', world.sender.path, world.receiver.path, '--origin', world.A.id);
  assert.equal(unnamed.status, 1);
  assert.equal(unnamed.stdout, '');
  assert.equal(unnamed.stderr, 'Invalid Id.');

  // --origin and --epoch belong to compare-origin only.
  const misplaced = await runArchive('verify', world.sender.path, '--origin', world.A.id);
  assert.equal(misplaced.status, 1);
  assert.equal(misplaced.stderr, '--origin and --epoch require compare-origin');
});

test('a ledger without optional streams or receipts has empty coverage', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  assert.deepEqual(archivedCoverage(db), { cases: { count: 0, firstReceipt: null, lastReceipt: null }, streams: [] });
});
