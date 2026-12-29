// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  X509Certificate,
} from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import signatureVector from '@sasakiuri/saika-protocol/v3/contracts/venue-signature-vector.json' with { type: 'json' };
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { NodeStore } from '../src/app/node-store.mjs';
import { startNode } from '../src/main.mjs';
import { receiptScopeKey } from '../src/procedure-validation.mjs';
import { createArchive, restoreArchive, verifyArchive } from '../src/records/archive/archive-snapshot.mjs';
import { compareVenueOrigin } from '../src/records/archive/archive-venue-origin.mjs';
import { operateWitness } from '../src/venue-authority-witness.mjs';
import { VenueExchange } from '../src/venue-sync/exchange.mjs';
import { startVenueSync } from '../src/venue-sync/service.mjs';
import { venueStatus } from '../src/venue-sync/status.mjs';
import { decodeFrame, encodeFrame, readVenueConfig, streamId } from '../src/venue-sync/wire.mjs';

import { httpsCall } from './support/node-harness.mjs';
import { looseBits } from './support/signature-text.mjs';
import { workDirectory } from './support/work-dir.mjs';

const directory = () => workDirectory('venue');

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

function context(t, openStores = true) {
  const dir = directory(),
    A = identity(),
    B = identity();
  const receipt = structuredClone(fixtures.find((f) => f.operation === 'RecordCaseReceipt').value);
  const { workspaceId } = receipt,
    meetId = receipt.payload.scope.meetId;
  const clerk = { workspaceId, meetId, principalId: randomUUID(), permission: 'case-clerk' };
  const configs = [A, B].map((self, i) => {
    const peer = i ? A : B;
    return {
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
    };
  });
  let stores = [];
  t.after(() => {
    stores.forEach((s) => s.close());
    rmSync(dir, { recursive: true, force: true });
  });
  if (openStores) for (const config of configs) stores.push(new NodeStore(config));
  function command(op) {
    const cmd = structuredClone(fixtures.find((f) => f.operation === op).value);
    if (op === 'RecordPartySubmission') {
      cmd.payload.caseId = receipt.payload.caseId;
      cmd.payload.expectedCaseRevision = '1';
    } else if (op === 'RecordAppealReceipt') {
      cmd.payload.scope.meetId = meetId;
      cmd.payload.grounds = 'PRIVATE GROUNDS';
    } else cmd.payload.facts = 'PRIVATE ORIGINAL';
    Object.assign(cmd, {
      workspaceId,
      commandId: randomUUID(),
      expiresAt: new Date(Date.now() + 100_000).toISOString(),
    });
    return cmd;
  }
  function reopen() {
    stores.forEach((s) => s.close());
    stores = configs.map((c) => new NodeStore(c));
  }
  return {
    dir,
    A,
    B,
    configs,
    workspaceId,
    meetId,
    receipt,
    clerk,
    command,
    submit: (op) => stores[0].submit(clerk, Buffer.from(JSON.stringify(command(op)))),
    reopen,
    get stores() {
      return stores;
    },
  };
}

test('a simulator original is delivered as a record and cannot be used as a notice', (t) => {
  const f = context(t, false);
  const [sender, receiver] = f.configs.map((c) => ({ ...c.venueSync, simulator: true }));
  const capture = {
    schemaVersion: '3.0',
    workspaceId: f.workspaceId,
    originSourceId: randomUUID(),
    eventId: randomUUID(),
    streamId: randomUUID(),
    captureSeq: '1',
    recordKind: 'OPAQUE_ORIGIN',
    bindingSegmentId: null,
    capturedAt: null,
    sourceOrder: '0',
    payloadSchema: 'test-document',
    data: {},
    eventDigest: digest({}),
  };
  const record = { type: 'SIMULATOR_ORIGINAL', capture, original: Buffer.from('{}').toString('base64') };
  const body = {
    type: 'VenueRecord',
    syncSessionId: randomUUID(),
    windowId: randomUUID(),
    sourceStreamId: randomUUID(),
    seq: '1',
    eventDigest: digest(record),
    record,
  };
  const frame = encodeFrame(sender, receiver.self, 'record', body);
  assert.deepEqual(decodeFrame(receiver, frame.channel, frame.bytes).body, body);
  const notice = encodeFrame(sender, receiver.self, 'notice', body);
  assert.throws(() => decodeFrame(receiver, notice.channel, notice.bytes), /Unexpected record/);
  assert.throws(() => decodeFrame(f.configs[1].venueSync, frame.channel, frame.bytes), /Unexpected record/);
});

function network(f) {
  const frames = [],
    transcript = [];
  let now = Date.now();
  const x = f.stores.map(
    (s, i) =>
      new VenueExchange(
        s.venue,
        (frame) => frames.push({ i, ...frame }),
        () => now,
      ),
  );
  const route = (frame, pkt = { qos: 1, retain: false }) => x[1 - frame.i].receive(frame.channel, frame.bytes, pkt);
  function pop(kind, deliver = true) {
    const frame = frames.shift();
    assert.ok(frame, 'expected ' + kind);
    const body = JSON.parse(Buffer.from(frame.bytes).toString()).body;
    assert.equal(frame.channel.split('/').at(-1), kind);
    transcript.push({ kind, ...frame, body });
    if (deliver) route(frame);
    return { ...frame, body };
  }
  function start() {
    x[0].tick();
    pop('hello');
    pop('challenge');
    pop('proof');
    pop('accept');
  }
  return {
    x,
    frames,
    transcript,
    pop,
    route,
    start,
    advance: (ms) => {
      now += ms;
      x[0].tick();
    },
  };
}

test('coverage measures a registered remote desk from the receiving ledger and exposes a held stream', (t) => {
  const f = context(t, false);
  const scope = f.receipt.payload.scope;
  const desk = { deskId: f.A.id, storeEpoch: f.A.epoch, channel: 'Venue annex', source: 'VENUE' };
  f.configs[1].receiptDeskRegisters = [{ scope, desks: [desk] }];
  f.reopen();
  const measure = () => f.stores[1].coverage.inputs(receiptScopeKey(scope)).desks[0];
  assert.equal(measure().state, 'NO_MARKERS');
  f.submit('RecordCaseReceipt');
  assert.equal(measure().through, '0');
  const net = network(f);
  net.start();
  net.pop('record');
  assert.deepEqual(measure(), { ...desk, through: '1', state: 'OBSERVED' });
  f.stores[1].venue.hold(f.A, f.B, 'STORE_REGRESSION');
  assert.equal(measure().state, 'HELD');
  f.reopen();
  assert.equal(measure().state, 'HELD');
});

test('an application receipt follows durable storage; redelivery after restart preserves originals and contiguous ACKs', (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  f.submit('RecordPartySubmission');
  const n = network(f);
  n.start();
  const record = n.pop('record');
  assert.deepEqual(Object.keys(record.body.record).sort(), [
    'caseDigest',
    'caseId',
    'caseRevision',
    'receiptNumber',
    'type',
  ]);
  n.pop('receipt', false); // broker delivered data, sender never got the application receipt
  const original = f.stores[0].cases.get(f.workspaceId, f.clerk, f.receipt.payload.caseId);
  assert.equal(f.stores[0].venue.ack(f.A, f.B), null);
  assert.equal(f.stores[1].venue.frontier(f.A), 1n);
  f.reopen();
  const m = network(f);
  m.start();
  assert.equal(m.pop('record').body.eventDigest, record.body.eventDigest);
  const first = m.pop('receipt');
  m.pop('record');
  const second = m.pop('receipt');
  m.route(first);
  m.route(second);
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '2');
  assert.deepEqual(f.stores[0].cases.get(f.workspaceId, f.clerk, f.receipt.payload.caseId), original);
  assert.equal(f.stores[1].venue.frontier(f.A), 2n);
  assert.equal(f.stores[1].db.prepare('SELECT COUNT(*) AS count FROM case_receipts').get().count, 0);
  const statusPath = join(f.dir, 'status.json');
  writeFileSync(
    statusPath,
    JSON.stringify(f.configs[1], (k, v) => (k === 'venueSync' ? undefined : v)),
  );
  const status = venueStatus(statusPath, { peer: f.A.id, after: '1' });
  assert.deepEqual(
    status.records.map((r) => r.caseRevision),
    ['2'],
  );
  assert.deepEqual(status.holds, []);
  const stream = status.streams.find((row) => row.node === f.A.id);
  assert.equal(stream.persistedThrough, '2');
  assert.equal(stream.highestStoredSeq, '2');
  const altered = { ...second.body, checkpointDigest: digest('conflicting signed statement') };
  m.route({ i: 1, ...encodeFrame(f.configs[1].venueSync, f.A, 'receipt', altered) });
  assert.equal(f.stores[0].venue.held(f.A, f.B), true);
});

test('a missing range in the retained register holds delivery and reports only the contiguous markers', (t) => {
  const f = context(t);
  const source = f.stores[0].venue;
  f.submit('RecordCaseReceipt');
  const first = JSON.parse(source.event(f.A, 1n).record);
  // A partially retained register contains the first and fourth markers, with neither intervening marker.
  const fourth = { ...first, caseId: randomUUID(), receiptNumber: 'R-FOUR' };
  source.insert(f.A, 4n, fourth, digest(fourth));
  const n = network(f);
  n.start();
  assert.equal(n.pop('record').body.seq, '1');
  n.pop('receipt');
  assert.equal(source.held(f.A, f.B), true);
  assert.equal(source.ack(f.A, f.B).persistedThrough, '1');
  assert.deepEqual(n.frames, []);
  f.reopen();
  const resumed = network(f);
  resumed.advance(3000);
  assert.deepEqual(resumed.frames, []);
  const statusPath = join(f.dir, 'retained-status.json');
  writeFileSync(statusPath, JSON.stringify({ ...f.configs[0], venueSync: undefined }));
  const status = venueStatus(statusPath);
  const stream = status.streams.find((row) => row.node === f.A.id);
  assert.equal(stream.persistedThrough, '1');
  assert.equal(stream.highestStoredSeq, '4');
  const empty = status.streams.find((row) => row.node === f.B.id);
  assert.equal(empty.persistedThrough, '0');
  assert.equal(empty.highestStoredSeq, '0');
  assert.equal(status.holds[0].reason, 'UNRECOVERABLE_RANGE');
  assert.equal(status.receipts[0].persistedThrough, '1');
  f.stores[0].venue.insert(f.B, 4n, fourth, digest(fourth));
  const tailOnly = venueStatus(statusPath).streams.find((row) => row.node === f.B.id);
  assert.equal(tailOnly.persistedThrough, '0');
  assert.equal(tailOnly.highestStoredSeq, '4');
});

test('resuming after an acknowledged filing detects a hole even when a later marker survives', (t) => {
  const f = context(t);
  const source = f.stores[0].venue;
  for (let i = 1; i <= 3; i++) {
    source.enqueue({ caseId: randomUUID(), receiptNumber: randomUUID(), caseRevision: '1', caseDigest: digest(i) });
  }
  const original = network(f);
  original.start();
  original.pop('record');
  original.pop('receipt');
  original.pop('record');
  original.pop('receipt');
  const third = original.pop('record', false);
  const first = original.transcript.find((frame) => frame.kind === 'record');
  assert.equal(source.ack(f.A, f.B).persistedThrough, '2');

  // A separate receiver fixture retains the first and third envelopes. The sender still holds receipt 2.
  f.configs[1].database = join(f.dir, 'partial-receiver.sqlite');
  f.reopen();
  const receiver = f.stores[1].venue;
  for (const frame of [first, third]) {
    receiver.insert(f.A, BigInt(frame.body.seq), frame.body.record, frame.body.eventDigest, frame.bytes);
  }
  const resumed = network(f);
  resumed.x[0].tick();
  assert.equal(resumed.pop('hello').body.fromSeq, '3');
  resumed.pop('challenge');
  resumed.pop('proof');
  assert.equal(resumed.pop('reject').body.code, 'STORE_REGRESSION');
  assert.deepEqual(resumed.frames, []);
  f.reopen();
  for (const { venue } of f.stores) assert.equal(venue.holdReason(f.A, f.B), 'STORE_REGRESSION');
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '2');
  assert.equal(f.stores[1].venue.event(f.A, 3n).digest, third.body.eventDigest);
});

test('older retained markers are indexed by epoch and gap fills roll back with the original records', (t) => {
  const f = context(t);
  const statusPath = join(f.dir, 'receiver.json');
  writeFileSync(statusPath, JSON.stringify({ ...f.configs[1], venueSync: undefined }));
  const marker = {
    type: 'CASE_REGISTER',
    caseId: randomUUID(),
    receiptNumber: randomUUID(),
    caseDigest: digest('fixture filing'),
  };
  function retain(sender, seq) {
    const record = { ...marker, caseRevision: String(seq) };
    f.stores[1].venue.insert(sender, BigInt(seq), record, digest(record));
  }
  function progress() {
    const stream = venueStatus(statusPath).streams.find((row) => row.node === f.A.id);
    return [stream.persistedThrough, stream.highestStoredSeq];
  }
  // Recreate the previous schema in this separate receiver database before adding its retained records.
  f.stores[1].db.exec('DROP TRIGGER extend_venue_ranges; DROP TABLE venue_ranges; PRAGMA user_version=1');
  for (const seq of [1, 4, 5, 7]) retain(f.A, seq);
  retain(f.B, 2);
  assert.deepEqual(progress(), ['1', '7']);
  f.reopen();
  assert.deepEqual(progress(), ['1', '7']);
  const { db, venue } = f.stores[1];
  db.exec('BEGIN');
  retain(f.A, 2);
  retain(f.A, 3);
  assert.equal(venue.frontier(f.A), 5n);
  db.exec('ROLLBACK');
  assert.equal(venue.frontier(f.A), 1n);
  assert.equal(venue.event(f.A, 2n), undefined);
  retain(f.A, 3);
  retain(f.A, 6);
  assert.deepEqual(progress(), ['1', '7']);
  retain(f.A, 2);
  assert.deepEqual(progress(), ['7', '7']);
  assert.equal(venue.frontier(f.B), 0n);
  f.reopen();
  assert.deepEqual(progress(), ['7', '7']);
});

test('a fresh filing notice survives reopening without crediting the missing original', (t) => {
  const f = context(t);
  for (const config of f.configs) {
    for (const peer of config.venueSync.peers.values())
      Object.assign(peer, { liveCaseNotices: true, batchCaseRegister: true });
  }
  const n = network(f);
  f.submit('RecordCaseReceipt');
  n.start();
  const first = n.pop('record', false);
  const next = f.command('RecordCaseReceipt');
  next.commandId = randomUUID();
  next.targetId = next.payload.caseId = randomUUID();
  f.stores[0].submit(f.clerk, Buffer.from(JSON.stringify(next)));
  n.x[0].filed();
  n.x[0].tick();
  const notice = n.pop('notice', false);
  n.route(notice);
  n.route(notice);
  assert.equal(n.frames.length, 0);
  assert.equal(f.stores[1].venue.frontier(f.A), 0n);
  assert.equal(f.stores[1].db.prepare('SELECT count(*) AS n FROM venue_notice_heads').get().n, 1);
  n.route(first);
  n.pop('receipt');
  n.pop('record');
  n.pop('receipt');
  assert.equal(f.stores[1].venue.frontier(f.A), 2n);
  f.reopen();
  const head = f.stores[1].db.prepare('SELECT seq,record,signed_frame FROM venue_notice_heads').get();
  assert.equal(head.seq, 2);
  assert.equal(JSON.parse(head.record).caseId, next.payload.caseId);
  assert.deepEqual(Buffer.from(head.signed_frame), Buffer.from(notice.bytes));
});

test('a peer with only the batch profile can continue ordered recovery', (t) => {
  const f = context(t);
  Object.assign(f.configs[0].venueSync.peers.get(f.B.id), { liveCaseNotices: true, batchCaseRegister: true });
  f.configs[1].venueSync.peers.get(f.A.id).batchCaseRegister = true;
  const n = network(f);
  f.submit('RecordCaseReceipt');
  n.x[0].tick();
  n.pop('hello');
  n.pop('reject');
  n.pop('hello');
  n.pop('challenge');
  n.pop('proof');
  n.pop('accept');
  n.pop('record');
  n.pop('receipt');
  assert.equal(f.stores[1].venue.frontier(f.A), 1n);
  assert.equal(n.frames.length, 0);
});

test('local filing continues through thirty simulated offline minutes and during register catch-up', (t) => {
  const f = context(t);
  const n = network(f);
  const source = f.stores[0];
  const receiver = f.stores[1].venue;
  const originals = [];
  function fileCase() {
    const cmd = f.command('RecordCaseReceipt');
    cmd.targetId = cmd.payload.caseId = randomUUID();
    cmd.payload.facts = 'Private filing ' + originals.length;
    source.submit(f.clerk, Buffer.from(JSON.stringify(cmd)));
    originals.push(source.cases.get(f.workspaceId, f.clerk, cmd.payload.caseId));
  }
  fileCase();
  n.start();
  n.pop('record');
  n.pop('receipt');
  for (let minute = 1; minute <= 30; minute++) {
    fileCase();
    n.advance(60_000);
    n.frames.length = 0; // Discard every transmission while disconnected.
  }
  assert.equal(source.venue.frontier(f.A), 31n);
  assert.equal(receiver.frontier(f.A), 1n);
  assert.equal(source.venue.ack(f.A, f.B).persistedThrough, '1');
  n.x.forEach((exchange) => exchange.reset());
  n.start();
  for (let seq = 2; seq <= originals.length; seq++) {
    const event = n.pop('record').body;
    assert.equal(event.seq, String(seq));
    assert.equal(event.record.caseDigest, originals[seq - 1].caseDigest);
    n.pop('receipt');
    if (seq === 6 || seq === 16) {
      fileCase();
      assert.ok(source.venue.frontier(f.A) - receiver.frontier(f.A) < 30n);
    }
  }
  assert.equal(originals.length, 33);
  assert.equal(source.venue.ack(f.A, f.B).persistedThrough, '33');
  assert.equal(receiver.frontier(f.A), 33n);
  for (const original of originals)
    assert.deepEqual(source.cases.get(f.workspaceId, f.clerk, original.caseId), original);
});

test('one disconnected office link reports the affected register and pending deliveries together', (t) => {
  const f = context(t);
  const name = join(f.dir, 'status.json');
  writeFileSync(
    name,
    JSON.stringify({ workspaceId: f.workspaceId, meetId: f.meetId, database: f.configs[0].database }),
  );
  const store = f.stores[0].venue;
  f.submit('RecordCaseReceipt');
  assert.equal(venueStatus(name).deliveryBacklog, undefined);
  store.observeTransport('DISCONNECTED');
  const first = venueStatus(name).connectionIncident;
  assert.equal(first.state, 'DISCONNECTED');
  assert.equal(first.localNodeId, f.A.id);
  assert.equal(first.priority, 'ACTION_REQUIRED');
  assert.deepEqual(first.destinations, [{ nodeId: f.B.id, epoch: f.B.epoch, through: '0', pending: '1' }]);
  store.observeTransport('DISCONNECTED');
  assert.deepEqual(venueStatus(name).connectionIncident, first);
  store.observeTransport('CONNECTED');
  const recovering = venueStatus(name).connectionIncident;
  assert.equal(recovering.state, 'RECOVERING');
  assert.deepEqual(recovering.destinations, first.destinations);
  const n = network(f);
  n.start();
  n.pop('record');
  f.submit('RecordPartySubmission');
  n.pop('receipt');
  const afterReconnect = venueStatus(name);
  assert.equal(afterReconnect.connectionIncident, undefined);
  assert.deepEqual(afterReconnect.deliveryBacklog, [{ nodeId: f.B.id, epoch: f.B.epoch, through: '1', pending: '1' }]);
  const summary = execFileSync(
    process.execPath,
    [fileURLToPath(new URL('../src/venue-sync/status.mjs', import.meta.url)), '--config', name, '--summary'],
    { encoding: 'utf8' },
  );
  assert.ok(summary.includes(`Current backlog · ${f.B.id} · ${f.B.epoch} · pending 1 · confirmed through 1`));
  n.pop('record');
  n.pop('receipt');
  assert.equal(venueStatus(name).deliveryBacklog[0].pending, '0');
  const later = { ...JSON.parse(store.event(f.A, 2n).record), caseRevision: '4' };
  store.insert(f.A, 4n, later, digest(later));
  assert.equal(venueStatus(name).deliveryBacklog[0].pending, null);
});

test('a connected office wakes for a committed filing and leaves a rolled-back filing unsent', async (t) => {
  const f = context(t);
  const serviceStore = f.stores[0],
    published = [];
  const client = Object.assign(new EventEmitter(), {
    connected: true,
    options: {},
    subscribe(topics, options, callback) {
      callback(
        null,
        topics.map(() => ({ qos: 1 })),
      );
    },
    publish(channel, bytes, options, callback) {
      published.push(JSON.parse(Buffer.from(bytes)));
      callback();
    },
    end() {},
  });
  const service = startVenueSync(serviceStore.venue, () => client);
  try {
    client.emit('connect');
    serviceStore.db.exec('BEGIN');
    serviceStore.venue.enqueue({
      caseId: randomUUID(),
      receiptNumber: randomUUID(),
      caseRevision: '1',
      caseDigest: digest('Cancelled test intake'),
    });
    serviceStore.db.exec('ROLLBACK');
    await Promise.resolve();
    assert.equal(published.length, 0);
    f.submit('RecordCaseReceipt');
    assert.equal(published.length, 0);
    await Promise.resolve();
    assert.deepEqual(
      published.map((frame) => frame.kind),
      ['hello'],
    );
  } finally {
    service.close();
  }
});

for (const failure of ['hello', 'record']) {
  test(`a synchronous ${failure} publish failure frees the slot for a retry without reconnecting`, async (t) => {
    const f = context(t);
    for (const config of f.configs) {
      for (const peer of config.venueSync.peers.values())
        Object.assign(peer, { liveCaseNotices: true, batchCaseRegister: true });
    }
    f.submit('RecordCaseReceipt');
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
    const warning = t.mock.method(console, 'error', () => {});
    const n = network(f);
    let attempts = 0;
    const client = Object.assign(new EventEmitter(), {
      connected: true,
      options: {},
      subscribe: (_channels, _options, done) => done(null, [{ qos: 1 }]),
      publish(channel, bytes, _options, done) {
        if (channel.endsWith('/' + failure) && ++attempts === 1) throw new Error('Cannot publish');
        n.frames.push({ i: 0, channel, bytes });
        done();
      },
      end() {},
    });
    const service = startVenueSync(f.stores[0].venue, () => client);
    function reply(kind) {
      const frame = n.pop(kind, false);
      client.emit('message', frame.channel, frame.bytes, { qos: 1, retain: false });
    }
    try {
      client.emit('connect');
      if (failure === 'hello') t.mock.timers.tick(2000);
      n.pop('hello');
      reply('challenge');
      n.pop('proof');
      reply('accept');
      await Promise.resolve();
      assert.equal(warning.mock.callCount(), 1);
      if (failure === 'record') t.mock.timers.tick(2000);
      n.pop('record');
      reply('receipt');
      assert.equal(attempts, 2);
      assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '1');
      assert.equal(f.stores[1].venue.frontier(f.A), 1n);
      assert.equal(n.frames.length, 0);
    } finally {
      service.close();
    }
  });
}

test('a batched sender stops at the first missing sequence within the requested window', (t) => {
  const f = context(t);
  const source = f.stores[0].venue;
  source.config.peers.get(f.B.id).batchCaseRegister = true;
  f.stores[1].venue.config.peers.get(f.A.id).batchCaseRegister = true;
  f.submit('RecordCaseReceipt');
  const first = JSON.parse(source.event(f.A, 1n).record);
  const next = f.command('RecordCaseReceipt');
  next.targetId = next.payload.caseId = randomUUID();
  f.stores[0].submit(f.clerk, Buffer.from(JSON.stringify(next)));
  const fourth = { ...first, caseId: randomUUID(), receiptNumber: randomUUID() };
  source.insert(f.A, 4n, fourth, digest(fourth));
  const n = network(f);
  n.start();
  n.pop('record');
  assert.equal(n.pop('receipt').body.persistedThrough, '2');
  assert.equal(source.ack(f.A, f.B).persistedThrough, '2');
  assert.equal(f.stores[1].venue.frontier(f.A), 2n);
  assert.equal(source.held(f.A, f.B), true);
  assert.deepEqual(n.frames, []);
});

test('a peer must accept the batch profile before receiving any grouped records', (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const sender = f.stores[0].venue.config.peers.get(f.B.id);
  sender.batchCaseRegister = true;
  const n = network(f);
  n.x[0].tick();
  n.pop('hello');
  assert.equal(n.pop('reject').body.code, 'CAPABILITY_MISMATCH');
  assert.equal(f.stores[1].venue.frontier(f.A), 0n);
  n.x.forEach((exchange) => exchange.reset());
  sender.batchCaseRegister = false;
  f.stores[1].venue.config.peers.get(f.A.id).batchCaseRegister = true;
  n.start();
  assert.equal(n.pop('record').body.seq, '1');
  n.pop('receipt');
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '1');
});

test('a batched register receipt commits contiguous signed filings together and retries a lost acknowledgement', (t) => {
  const f = context(t);
  f.stores[0].venue.config.peers.get(f.B.id).batchCaseRegister = true;
  f.stores[1].venue.config.peers.get(f.A.id).batchCaseRegister = true;
  for (let i = 0; i < 65; i++) {
    const cmd = f.command('RecordCaseReceipt');
    cmd.targetId = cmd.payload.caseId = randomUUID();
    f.stores[0].submit(f.clerk, Buffer.from(JSON.stringify(cmd)));
  }
  const n = network(f);
  n.start();
  const first = n.pop('record', false);
  const members = JSON.parse(Buffer.from(first.bytes)).map((value) => Buffer.from(value, 'base64'));
  assert.equal(members.length, 64);
  const withoutSecond = members.filter((_, i) => i !== 1).map((value) => value.toString('base64'));
  assert.throws(() => n.route({ ...first, bytes: Buffer.from(JSON.stringify(withoutSecond)) }), /contiguous|gap/);
  assert.equal(f.stores[1].venue.frontier(f.A), 0n);
  const statement = f.stores[1].db.prepare('SELECT 1');
  const pointReads = t.mock.method(Object.getPrototypeOf(statement), 'get');
  const prepare = t.mock.method(f.stores[1].db, 'prepare');
  n.route(first);
  const statements = prepare.mock.callCount();
  prepare.mock.restore();
  const reads = pointReads.mock.callCount();
  pointReads.mock.restore();
  assert.ok(reads < members.length, `Made ${reads} point lookups for ${members.length} contiguous filings`);
  assert.ok(
    statements < members.length,
    `Prepared ${statements} SQL statements for ${members.length} received filings`,
  );
  assert.equal(n.pop('receipt', false).body.persistedThrough, '64');
  assert.equal(f.stores[0].venue.ack(f.A, f.B), null);
  n.advance(2500);
  n.pop('record');
  n.pop('receipt');
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '64');
  for (const [index, bytes] of members.entries()) {
    const seq = index + 1;
    const row = f.stores[1].db
      .prepare('SELECT source_frame FROM venue_events WHERE sender=? AND epoch=? AND seq=?')
      .get(f.A.id, f.A.epoch, seq);
    assert.deepEqual(Buffer.from(row.source_frame), bytes);
  }
  n.pop('hello');
  n.pop('challenge');
  n.pop('proof');
  n.pop('accept');
  n.pop('record');
  n.pop('receipt');
  f.reopen();
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '65');
  assert.equal(f.stores[1].venue.frontier(f.A), 65n);
});

test('receiving a signed office record and filing a waiting local receipt use one durable commit', async (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  n.start();
  const receiver = f.stores[1];
  const command = f.command('RecordCaseReceipt');
  const exec = t.mock.method(receiver.db, 'exec');
  const local = receiver.submitRequest(f.clerk, Buffer.from(JSON.stringify(command)), () => f.clerk);
  n.pop('record');
  const result = await local;
  assert.equal(result.phase, 'COMMITTED');
  assert.equal(n.pop('receipt').body.persistedThrough, '1');
  assert.equal(exec.mock.calls.filter((call) => call.arguments[0] === 'COMMIT').length, 1);
  exec.mock.restore();
  f.reopen();
  assert.equal(f.stores[1].venue.frontier(f.A), 1n);
  assert.equal(f.stores[1].submit(f.clerk, Buffer.from(JSON.stringify(command))).replayed, true);
});

test('a failed shared office commit acknowledges neither record and both can be retried', async (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  n.start();
  const receiver = f.stores[1];
  receiver.db.exec(`
    CREATE TEMP TABLE test_parent(id INTEGER PRIMARY KEY);
    CREATE TEMP TABLE test_child(id INTEGER REFERENCES test_parent(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TEMP TRIGGER fail_remote_commit AFTER INSERT ON venue_events BEGIN INSERT INTO test_child VALUES(1); END;
  `);
  const command = f.command('RecordCaseReceipt');
  const bytes = Buffer.from(JSON.stringify(command));
  const local = receiver.submitRequest(f.clerk, bytes, () => f.clerk);
  const frame = n.pop('record', false);
  assert.throws(() => n.route(frame), /FOREIGN KEY/);
  assert.equal(n.frames.length, 0);
  assert.equal(receiver.venue.frontier(f.A), 0n);
  await assert.rejects(local, /FOREIGN KEY/);
  assert.equal(receiver.db.prepare('SELECT 1 FROM commands WHERE id=?').get(command.commandId), undefined);

  receiver.db.exec('DROP TRIGGER fail_remote_commit');
  const retried = receiver.submitRequest(f.clerk, bytes, () => f.clerk);
  n.route(frame);
  assert.equal((await retried).replayed, false);
  assert.equal(n.pop('receipt').body.persistedThrough, '1');
  f.reopen();
  assert.equal(f.stores[1].venue.frontier(f.A), 1n);
  assert.equal(f.stores[1].submit(f.clerk, bytes).replayed, true);
});

test('a declined local filing leaves the received office record and other valid filings durable', async (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  n.start();
  const receiver = f.stores[1];
  const expired = f.command('RecordCaseReceipt');
  expired.expiresAt = new Date(Date.now() - 1000).toISOString();
  const good = f.command('RecordCaseReceipt');
  const submit = (cmd) => receiver.submitRequest(f.clerk, Buffer.from(JSON.stringify(cmd)), () => f.clerk);
  const local = Promise.allSettled([submit(expired), submit(good)]);
  n.pop('record');
  const [refused, accepted] = await local;
  assert.equal(refused.status, 'rejected');
  assert.equal(refused.reason.code, 'COMMAND_EXPIRED');
  assert.equal(accepted.status, 'fulfilled');
  assert.equal(accepted.value.phase, 'COMMITTED');
  assert.equal(n.pop('receipt').body.persistedThrough, '1');
  f.reopen();
  assert.equal(f.stores[1].venue.frontier(f.A), 1n);
  assert.equal(f.stores[1].submit(f.clerk, Buffer.from(JSON.stringify(good))).replayed, true);
});

test('an outstanding filing opens the next receipt window as soon as its predecessor is durable', (t) => {
  const f = context(t),
    n = network(f);
  for (let seq = 1; seq <= 65; seq++) {
    const cmd = f.command('RecordCaseReceipt');
    cmd.targetId = cmd.payload.caseId = randomUUID();
    f.stores[0].submit(f.clerk, Buffer.from(JSON.stringify(cmd)));
  }
  n.start();
  for (let seq = 1; seq <= 64; seq++) {
    assert.equal(n.pop('record').body.seq, String(seq));
    assert.equal(n.pop('receipt').body.persistedThrough, String(seq));
  }
  assert.equal(n.pop('hello').body.fromSeq, '65');
  n.pop('challenge');
  n.pop('proof');
  n.pop('accept');
  n.pop('record');
  n.pop('receipt');
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '65');
  assert.equal(n.frames.length, 0);
});

test('a stopped records office retains its last local position and the receipts known at shutdown', (t) => {
  const f = context(t);
  const file = join(f.dir, 'shutdown-status.json');
  writeFileSync(
    file,
    JSON.stringify({ workspaceId: f.workspaceId, meetId: f.meetId, database: f.configs[0].database }),
  );
  const status = () => venueStatus(file);
  f.stores[0].db.exec('ALTER TABLE venue_transport_status DROP COLUMN last_shutdown; PRAGMA user_version=1');
  assert.equal(status().lastShutdown, undefined);
  f.reopen(); // Open a ledger from before shutdown records were supported.
  assert.equal(status().lastShutdown, undefined);
  f.submit('RecordCaseReceipt');
  const updates = network(f);
  updates.start();
  updates.pop('record');
  updates.pop('receipt');
  f.submit('RecordPartySubmission');
  f.stores[0].venue.observeTransport('STOPPED');
  const cut = status().lastShutdown;
  assert.equal(cut.persistedThrough, '2');
  assert.equal(cut.highestStoredSeq, '2');
  assert.equal(cut.localNodeId, f.A.id);
  assert.equal(cut.localEpoch, f.A.epoch);
  assert.ok(Number.isFinite(Date.parse(cut.stoppedAt)));
  assert.deepEqual(cut.destinations, [{ nodeId: f.B.id, epoch: f.B.epoch, through: '1', pending: '1' }]);
  f.reopen();
  f.stores[0].venue.observeTransport('CONNECTING');
  const later = f.command('RecordCaseReceipt');
  later.targetId = later.payload.caseId = randomUUID();
  f.stores[0].submit(f.clerk, Buffer.from(JSON.stringify(later)));
  assert.deepEqual(status().lastShutdown, cut);
  assert.equal(status().streams.find((s) => s.isLocal).persistedThrough, '3');
});

test('a broker-reported client identity conflict quarantines its enrollment across restart', (t) => {
  const f = context(t);
  const filename = join(f.dir, 'conflict.json');
  writeFileSync(
    filename,
    JSON.stringify({ workspaceId: f.workspaceId, meetId: f.meetId, database: f.configs[0].database }),
  );
  const status = () => venueStatus(filename);
  f.stores[0].db.exec('DROP TABLE venue_identity_conflicts'); // A ledger from before conflict recording.
  assert.equal(status().identityConflicts, undefined);
  f.reopen();
  const client = Object.assign(new EventEmitter(), { end: t.mock.fn() });
  const transport = startVenueSync(f.stores[0].venue, () => client);
  try {
    f.submit('RecordCaseReceipt');
    client.emit('disconnect', { reasonCode: 0x8b }); // Broker shutdown is recoverable.
    assert.equal(client.end.mock.callCount(), 0);
    client.emit('disconnect', { reasonCode: 0x8e });
    assert.equal(client.end.mock.callCount(), 1);
    client.emit('close');
    const [conflict] = status().identityConflicts;
    assert.equal(conflict.nodeId, f.A.id);
    assert.equal(conflict.epoch, f.A.epoch);
    assert.equal(conflict.active, 1);
    assert.ok(Number.isFinite(Date.parse(conflict.recordedAt)));
    f.submit('RecordPartySubmission');
    assert.equal(f.stores[0].venue.frontier(f.A), 2n);
    assert.equal(status().receipts.length, 0);
    transport.close();
    f.reopen();
    const blocked = startVenueSync(f.stores[0].venue, () => assert.fail('quarantined identity reconnected'));
    blocked.close();
    assert.deepEqual(status().identityConflicts, [conflict]);
    assert.equal(status().streams.filter((stream) => stream.active && stream.isLocal).length, 1);
    const renewed = { ...identity(), id: f.A.id, previousEpoch: f.A.epoch };
    assert.throws(
      () => f.stores[0].venue.register({ ...f.A, epoch: renewed.epoch, previousEpoch: f.A.epoch }, true),
      /new signing key/,
    );
    f.configs[0].venueSync.self = renewed;
    f.configs[0].venueSync.privateKey = renewed.privateKey;
    f.reopen();
    const connect = t.mock.fn(() => Object.assign(new EventEmitter(), { end() {} }));
    const resumed = startVenueSync(f.stores[0].venue, connect);
    resumed.close();
    assert.equal(connect.mock.callCount(), 1);
    assert.deepEqual({ ...status().identityConflicts[0] }, { ...conflict, active: 0 });
    assert.equal(f.stores[0].venue.frontier(f.A), 2n);
  } finally {
    transport.close();
  }
});

test('a copied venue enrollment cannot exercise office authority before either desk sees a collision', (t) => {
  const f = context(t, false);
  Object.assign(f.configs[0], { nodeId: f.A.id, ownerEpoch: f.A.epoch });
  f.configs[1] = { ...f.configs[0], database: f.configs[1].database };
  f.reopen();
  const actor = { ...f.clerk, permission: 'procedure-official' };
  const issue = structuredClone(fixtures.find((v) => v.operation === 'IssueDecision').value);
  Object.assign(issue, { workspaceId: f.workspaceId, expiresAt: new Date(Date.now() + 60000).toISOString() });
  for (const store of f.stores) {
    assert.equal(store.supportedCommands(actor).includes('IssueDecision'), false);
    assert.throws(() => store.submit(actor, Buffer.from(JSON.stringify(issue))), {
      code: 'VENUE_AUTHORITY_FENCE_REQUIRED',
    });
    assert.ok(store.supportedCommands(f.clerk).includes('RecordCaseReceipt'));
  }
});

test('venue setup and status reject conflicting file contents before using identities or opening a ledger', (t) => {
  const f = context(t, false);
  const file = join(f.dir, 'local.json');
  const ids = { workspaceId: f.workspaceId, meetId: f.meetId };
  writeFileSync(file, '{"workspace\\u0049d":"conflict",' + JSON.stringify(ids).slice(1));
  assert.throws(() => readVenueConfig(file, ids), /unique property names/);
  assert.throws(() => venueStatus(file), /unique property names/);
  writeFileSync(file, Buffer.concat([Buffer.from('{"label":"'), Buffer.of(0xff), Buffer.from('"}')]));
  assert.throws(() => readVenueConfig(file, ids), /UTF-8/);
  writeFileSync(file, JSON.stringify(ids) + ' '.repeat(256 * 1024));
  assert.throws(() => readVenueConfig(file, ids), /size limit/);
  for (const broker of [
    'wss:venue.test/mqtt',
    'wss://@venue.test/mqtt',
    'wss://example.test/..',
    'mqtts://venue.test:0',
    'mqtts://ve\nnue.test',
  ]) {
    writeFileSync(file, JSON.stringify({ ...ids, broker }));
    assert.throws(() => readVenueConfig(file, ids), /broker/);
  }
});

test('the independent witness binds one running desk and only a signed stop releases it', (t) => {
  const f = context(t, false);
  const witness = join(f.dir, 'custodian.sqlite');
  const enrollment = operateWitness('init', witness, { workspaceId: f.workspaceId, nodeId: f.A.id });
  Object.assign(f.configs[0], enrollment, { nodeId: f.A.id, ownerEpoch: f.A.epoch });
  f.configs[1] = { ...f.configs[0], database: f.configs[1].database };
  f.reopen();
  const read = (i, suffix) =>
    JSON.parse(readFileSync(f.configs[i].database + '.authority-' + suffix + '.json', 'utf8'));
  const request = join(f.dir, 'ambiguous.json');
  writeFileSync(request, '{"nodeId":"different",' + JSON.stringify(read(0, 'request')).slice(1));
  const response = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../src/venue-authority-witness.mjs', import.meta.url)), 'permit', witness, request],
    { encoding: 'utf8' },
  );
  assert.equal(response.status, 1);
  assert.match(response.stderr, /unique property names/);
  const signed = operateWitness('permit', witness, read(0, 'request'));
  const actor = { ...f.clerk, permission: 'procedure-official' };
  const current = () => f.stores.map((s) => s.supportedCommands(actor).includes('IssueDecision'));
  const permit = f.configs[0].database + '.authority-permit.json';
  writeFileSync(permit, '{"signature":"ambiguous",' + JSON.stringify(signed).slice(1));
  assert.deepEqual(current(), [false, false]);
  writeFileSync(permit, JSON.stringify(signed) + ' '.repeat(8192));
  assert.deepEqual(current(), [false, false]);
  for (const cfg of f.configs) writeFileSync(cfg.database + '.authority-permit.json', JSON.stringify(signed));
  assert.deepEqual(current(), [true, false]);
  assert.throws(() => operateWitness('permit', witness, read(1, 'request')), /no verified stop/);
  assert.throws(() => operateWitness('release', witness, signed), /stop receipt/);
  const previous = read(0, 'request');
  f.reopen();
  assert.deepEqual(current(), [false, false]);
  assert.throws(() => operateWitness('permit', witness, read(0, 'request')), /no verified stop/);
  operateWitness('release', witness, read(0, 'stopped'));
  assert.throws(() => operateWitness('permit', witness, previous), /already stopped/);
  writeFileSync(
    f.configs[1].database + '.authority-permit.json',
    JSON.stringify(operateWitness('permit', witness, read(1, 'request'))),
  );
  assert.deepEqual(current(), [false, true]);
});

test('an office with a recorded identity conflict keeps intake open and holds new authority decisions', (t) => {
  const f = context(t, false);
  Object.assign(f.configs[0], { nodeId: f.A.id, ownerEpoch: f.A.epoch });
  const witness = join(f.dir, 'custodian.sqlite');
  Object.assign(f.configs[0], operateWitness('init', witness, { workspaceId: f.workspaceId, nodeId: f.A.id }));
  f.reopen();
  const dbPath = f.configs[0].database;
  const session = JSON.parse(readFileSync(dbPath + '.authority-request.json', 'utf8'));
  writeFileSync(dbPath + '.authority-permit.json', JSON.stringify(operateWitness('permit', witness, session)));
  const actor = { ...f.clerk, permission: 'procedure-official' };
  const issue = structuredClone(fixtures.find((v) => v.operation === 'IssueDecision').value);
  Object.assign(issue, { workspaceId: f.workspaceId, expiresAt: new Date(Date.now() + 60000).toISOString() });
  assert.ok(f.stores[0].supportedCommands(actor).includes('IssueDecision'));
  f.stores[0].venue.recordIdentityConflict();
  const check = () => {
    assert.ok(!f.stores[0].supportedCommands(actor).includes('IssueDecision'));
    assert.throws(() => f.stores[0].submit(actor, Buffer.from(JSON.stringify(issue))), {
      code: 'VENUE_IDENTITY_CONFLICT',
    });
    assert.ok(f.stores[0].supportedCommands(f.clerk).includes('RecordCaseReceipt'));
  };
  check();
  const filing = f.submit('RecordCaseReceipt');
  delete f.configs[0].venueSync;
  f.reopen();
  check();
  assert.equal(f.stores[0].result(f.clerk, filing.commandId).resultRef.id, filing.resultRef.id);
});

for (const blocked of ['hello', 'proof']) {
  test(`a locally busy ${blocked} channel resumes as soon as transport capacity returns`, (t) => {
    const f = context(t);
    f.submit('RecordCaseReceipt');
    const n = network(f);
    const publish = n.x[0].publish;
    let busy = true;
    n.x[0].publish = (frame) => (busy && frame.channel.endsWith('/' + blocked) ? false : publish(frame));
    n.x[0].tick();
    if (blocked === 'proof') {
      n.pop('hello');
      n.pop('challenge');
    }
    assert.equal(n.frames.length, 0);
    busy = false;
    n.advance(1);
    const held = n.pop(blocked, false);
    n.advance(1999);
    assert.equal(n.frames.length, 0);
    n.advance(1);
    assert.deepEqual(n.pop(blocked, false).body, held.body);
    n.route(held);
    if (blocked === 'hello') {
      n.pop('challenge');
      n.pop('proof');
    }
    n.pop('accept');
    n.pop('record');
    n.pop('receipt');
    assert.equal(f.stores[1].venue.frontier(f.A), 1n);
    assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '1');
  });
}

function pendingGreeting(t) {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  n.x[0].tick();
  const hello = n.pop('hello', false);
  const start = Date.parse(hello.body.expiresAt) - 30_000;
  const expiresAfter = (ms) => new Date(start + ms).toISOString().replace('Z', '1Z');
  const greeting = (expiresAt) => ({
    i: 0,
    ...encodeFrame(f.configs[0].venueSync, f.B, 'hello', { ...hello.body, expiresAt }),
  });
  const reply = (body, expiresAt) =>
    n.route({ i: 1, ...encodeFrame(f.configs[1].venueSync, f.A, 'challenge', { ...body, expiresAt }) });
  return { n, hello, expiresAfter, greeting, reply };
}

test('a fractional expiry remains live through its final clock tick and a disconnect', (t) => {
  const { n, greeting, expiresAfter } = pendingGreeting(t);
  const frame = greeting(expiresAfter(0));
  n.route(frame);
  const challenge = n.pop('challenge', false);
  assert.equal(challenge.body.expiresAt, expiresAfter(0));
  n.x[1].disconnect();
  n.x[1].tick();
  n.route(frame);
  assert.deepEqual(n.pop('challenge', false).body, challenge.body);
  n.advance(1);
  n.route(frame);
  assert.equal(n.frames.length, 0);
});

test('a fractional expiry cannot extend the thirty-second greeting interval', (t) => {
  const { n, hello, greeting, expiresAfter } = pendingGreeting(t);
  n.route(greeting(expiresAfter(30_000)));
  assert.equal(n.frames.length, 0);
  n.route(hello);
  assert.equal(n.pop('challenge', false).body.expiresAt, hello.body.expiresAt);
});

test('the reply honors the earlier expiry of its greeting within the same millisecond', (t) => {
  const { n, hello, reply, expiresAfter } = pendingGreeting(t);
  n.route(hello);
  const challenge = n.pop('challenge', false);
  n.advance(1);
  reply(challenge.body, expiresAfter(30_000));
  assert.equal(n.frames.length, 0);
  n.route(challenge);
  assert.equal(n.pop('proof', false).body.requestId, hello.body.requestId);
});

test('a reply with a shorter lifetime bounds retries before a new request starts', (t) => {
  const { n, hello, reply, expiresAfter } = pendingGreeting(t);
  n.route(hello);
  reply(n.pop('challenge', false).body, expiresAfter(2_000));
  const first = n.pop('proof', false);
  n.advance(2_000);
  assert.deepEqual(n.pop('proof', false).body, first.body);
  n.advance(1);
  assert.notEqual(n.pop('hello', false).body.requestId, hello.body.requestId);
});

test('retrying a replacement session leaves the current window open until acceptance', (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  n.start();
  const original = n.pop('record', false);

  n.x[0].reset();
  n.x[0].tick();
  const hello = n.pop('hello');
  const challenge = n.pop('challenge', false);
  n.route(hello);
  assert.deepEqual(n.pop('challenge', false).body, challenge.body);

  n.route(original);
  assert.equal(n.pop('receipt', false).body.windowId, original.body.windowId);
  n.route(challenge);
  const proof = n.pop('proof');
  const accepted = n.pop('accept', false);
  n.route(proof);
  assert.deepEqual(n.pop('accept', false).body, accepted.body);
  assert.notEqual(accepted.body.windowId, original.body.windowId);

  n.route(accepted);
  const retry = n.pop('record');
  assert.equal(retry.body.windowId, accepted.body.windowId);
  n.pop('receipt');
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '1');
  assert.equal(f.stores[1].venue.frontier(f.A), 1n);
  assert.equal(n.frames.length, 0);
});

test('a receiver hold reaches the sender on the current request only', (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  f.stores[1].venue.hold(f.A, f.B, 'STORE_REGRESSION');
  n.x[0].tick();
  const hello = n.pop('hello');
  const old = n.pop('reject', false);
  assert.equal(old.body.requestId, hello.body.requestId);
  assert.equal(old.body.code, 'STORE_REGRESSION');

  n.x[0].reset();
  n.x[0].tick();
  n.pop('hello');
  n.route(old);
  assert.equal(f.stores[0].venue.held(f.A, f.B), false);
  n.pop('reject');
  assert.equal(f.stores[0].venue.holdReason(f.A, f.B), 'STORE_REGRESSION');
  n.advance(30_000);
  assert.equal(n.frames.length, 0);
});

test('a broker disconnect before and after acceptance retries the same live handshake', (t) => {
  // Node runs after hooks in registration order. Both ledgers must remain open until sync stops.
  const services = [];
  t.after(() => {
    for (const { service } of services) service.close();
    for (const { store } of services) {
      assert.equal(store.db.prepare('SELECT state FROM venue_transport_status').get().state, 'STOPPED');
    }
  });
  const f = context(t);
  f.submit('RecordCaseReceipt');
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  const pending = [];
  const clients = f.stores.map((store, i) => {
    const client = Object.assign(new EventEmitter(), {
      connected: true,
      options: {},
      subscribe: (topics, options, cb) =>
        cb(
          null,
          topics.map(() => ({ qos: 1 })),
        ),
      publish: (topic, bytes, options, cb) => {
        pending.push({ i, topic, bytes });
        cb();
      },
      end() {},
    });
    services.push({ store, service: startVenueSync(store.venue, () => client) });
    return client;
  });
  function take(kind, deliver = true) {
    const frame = pending.shift();
    assert.equal(frame?.topic.split('/').at(-1), kind);
    if (deliver) clients[1 - frame.i].emit('message', frame.topic, frame.bytes, { qos: 1, retain: false });
    return JSON.parse(Buffer.from(frame.bytes).toString()).body;
  }
  function reconnect(offlineMs = 3000) {
    for (const client of clients) client.emit('close');
    t.mock.timers.tick(offlineMs);
    for (const client of clients) client.emit('connect');
  }
  clients.forEach((client) => client.emit('connect'));
  const hello = take('hello');
  const challenge = take('challenge', false);
  reconnect();
  assert.deepEqual(take('hello'), hello);
  assert.deepEqual(take('challenge'), challenge);
  const proof = take('proof');
  const accept = take('accept', false);
  reconnect();
  assert.deepEqual(take('proof'), proof);
  assert.equal(f.stores[1].venue.frontier(f.A), 0n);
  assert.equal(f.stores[0].venue.ack(f.A, f.B), null);
  assert.deepEqual(take('accept'), accept);
  const record = take('record');
  assert.equal(record.windowId, accept.windowId);
  assert.equal(record.syncSessionId, accept.syncSessionId);
  assert.equal(take('receipt').persistedThrough, '1');
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '1');
  assert.equal(pending.length, 0);

  f.submit('RecordPartySubmission');
  reconnect();
  const next = take('hello');
  assert.notEqual(next.requestId, hello.requestId);
  assert.equal(next.fromSeq, '2');
  take('challenge');
  take('proof');
  const late = pending[0];
  const expired = take('accept', false);
  reconnect(31_000);
  assert.notEqual(take('hello').requestId, next.requestId);
  clients[0].emit('message', late.topic, late.bytes, { qos: 1, retain: false });
  take('challenge');
  take('proof');
  assert.equal(f.stores[1].venue.frontier(f.A), 1n);
  assert.notEqual(take('accept').syncSessionId, expired.syncSessionId);
  assert.equal(take('record').seq, '2');
  assert.equal(take('receipt').persistedThrough, '2');
  assert.equal(pending.length, 0);
});

test('independent archive checkpoints reveal simultaneous rollback of two venue case registers', async (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  n.start();
  n.pop('record');
  n.pop('receipt');
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '1');
  assert.equal(f.stores[1].venue.frontier(f.A), 1n);
  const savePair = (cut) =>
    Promise.all(f.configs.map((config, index) => createArchive(config.database, join(f.dir, cut + index))));
  const earlier = await savePair('earlier');
  f.submit('RecordPartySubmission');
  n.advance(2100);
  n.pop('record');
  n.pop('receipt');
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '2');
  assert.equal(f.stores[1].venue.frontier(f.A), 2n);
  const current = await savePair('current');
  for (const [index, manifest] of current.entries()) {
    const stale = join(f.dir, 'earlier' + index);
    const digest = manifest.file.sha256;
    assert.notEqual(digest, earlier[index].file.sha256);
    assert.deepEqual(await verifyArchive(stale), earlier[index]);
    await assert.rejects(
      restoreArchive(stale, join(f.dir, 'standby' + index), { sha256: digest }),
      /expected archive digest/i,
    );
    assert.deepEqual(await verifyArchive(join(f.dir, 'current' + index), { sha256: digest }), manifest);
  }
});

test('requires live bilateral proof, scoped topics and keys, and checks the checkpoint against the sent range', (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  n.x[0].tick();
  const hello = n.pop('hello', false);
  assert.throws(() => n.route(hello, { retain: true, qos: 1 }), /MQTT/);
  assert.throws(() => n.route({ ...hello, channel: hello.channel + '/another' }), /route/);
  const envelope = JSON.parse(Buffer.from(hello.bytes));
  envelope.body.fromSeq = '2';
  assert.throws(() => n.route({ ...hello, bytes: Buffer.from(JSON.stringify(envelope)) }), /signature/);
  assert.throws(
    () => decodeFrame({ ...f.configs[1].venueSync, meetId: randomUUID() }, hello.channel, hello.bytes),
    /route/,
  );
  n.route(hello);
  n.pop('challenge');
  const proof = n.pop('proof', false);
  const fake = { ...proof.body, transcriptDigest: digest('unrelated transcript') };
  n.route({ i: 0, ...encodeFrame(f.configs[0].venueSync, f.B, 'proof', fake) });
  assert.equal(n.frames.length, 0);
  n.route(proof);
  n.pop('accept');
  const record = n.pop('record', false);
  n.x[1].reset();
  n.route(record);
  assert.equal(f.stores[1].venue.frontier(f.A), 0n);
  n.x[0].reset();
  n.start();
  n.pop('record');
  const receipt = n.pop('receipt', false);
  n.route({
    i: 1,
    ...encodeFrame(f.configs[1].venueSync, f.A, 'receipt', {
      ...receipt.body,
      checkpointDigest: digest('wrong manifest'),
    }),
  });
  assert.equal(f.stores[0].venue.ack(f.A, f.B), null);
  assert.ok(f.stores[0].venue.held(f.A, f.B));
});

test('an approved peer cannot advance past a missing receiver range or reactivate a retired epoch', (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  n.x[0].tick();
  const hello = n.pop('hello', false);
  const newHello = { ...hello.body, fromSeq: '2' };
  n.route({ i: 0, ...encodeFrame(f.configs[0].venueSync, f.B, 'hello', newHello) });
  const challenge = n.pop('challenge', false);
  n.route({
    i: 0,
    ...encodeFrame(f.configs[0].venueSync, f.B, 'proof', {
      type: 'SyncProof',
      requestId: newHello.requestId,
      transcriptDigest: digest({ hello: newHello, challenge: challenge.body }),
    }),
  });
  assert.equal(n.pop('reject', false).body.code, 'STORE_REGRESSION');
  f.reopen();
  assert.ok(f.stores[1].venue.held(f.A, f.B));
  const config = f.configs[1].venueSync;
  const old = config.peers.get(f.A.id),
    updated = { ...old, previousEpoch: old.epoch, epoch: randomUUID() };
  config.peers.set(old.id, updated);
  f.reopen();
  assert.equal(f.stores[1].venue.held(updated, f.B), false);
  const refused = { ...config, peers: new Map([[old.id, { ...old, previousEpoch: updated.epoch }]]) };
  const store = f.stores[1].venue;
  assert.throws(() => store.register(refused.peers.get(old.id), false), /Retired/);
  assert.equal(streamId(f.workspaceId, f.meetId, f.A.id), streamId(f.workspaceId, f.meetId, old.id));
});

test('a newer signed receipt that moves backward suspends this direction, and older revisions are ignored', (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  f.submit('RecordPartySubmission');
  const n = network(f);
  n.start();
  n.pop('record');
  const first = n.pop('receipt');
  n.pop('record');
  n.pop('receipt');
  const sendReceipt = (body) => n.route({ i: 1, ...encodeFrame(f.configs[1].venueSync, f.A, 'receipt', body) });
  sendReceipt({ ...first.body, checkpointDigest: digest('stale mismatch') });
  assert.equal(f.stores[0].venue.held(f.A, f.B), false);
  sendReceipt({ ...first.body, receiptRevision: '3' });
  assert.equal(f.stores[0].db.prepare('SELECT reason FROM venue_holds').get().reason, 'STORE_REGRESSION');
});

const broker = process.env.SAIKA_MOSQUITTO ?? 'mosquitto';
const available = /mosquitto version/i.test(spawnSync(broker, ['-h'], { encoding: 'utf8' }).stdout ?? '');

test(
  'two Nodes exchange administrative markers over a Mosquitto MQTT 5 loopback broker and recover after its session state is lost',
  { skip: available ? false : 'Install mosquitto or set SAIKA_MOSQUITTO', timeout: 40_000 },
  async (t) => {
    const f = context(t, false),
      dir = f.dir;
    const run = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
    run(
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-noenc',
      '-days',
      '1',
      '-subj',
      '/CN=Test CA',
      '-keyout',
      'ca.key',
      '-out',
      'ca.pem',
    );
    for (const [name, cn, usage] of [
      ['broker', 'localhost', 'serverAuth'],
      ['api', 'localhost', 'serverAuth'],
      ['inspection', 'localhost', 'serverAuth'],
      ['clerk', f.clerk.principalId, 'clientAuth'],
      ['a', f.A.id, 'clientAuth'],
      ['b', f.B.id, 'clientAuth'],
    ]) {
      run(
        'req',
        '-new',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:P-256',
        '-noenc',
        '-subj',
        '/CN=' + cn,
        '-keyout',
        name + '.key',
        '-out',
        name + '.csr',
      );
      writeFileSync(
        join(dir, 'ext'),
        'basicConstraints=CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=' + usage + '\n',
      );
      run(
        'x509',
        '-req',
        '-in',
        name + '.csr',
        '-CA',
        'ca.pem',
        '-CAkey',
        'ca.key',
        '-CAcreateserial',
        '-days',
        '1',
        '-extfile',
        'ext',
        '-out',
        name + '.pem',
      );
    }
    const portServer = net.createServer();
    portServer.listen(0, '127.0.0.1');
    await once(portServer, 'listening');
    const port = portServer.address().port;
    const stopped = once(portServer, 'close');
    portServer.close();
    await stopped;
    const prefix = 'saika/v3/' + f.workspaceId + '/venues/';
    writeFileSync(
      join(dir, 'acl'),
      'pattern write ' + prefix + '+/from/%u/+\npattern read ' + prefix + '%u/from/+/+\n',
    );
    writeFileSync(
      join(dir, 'mosquitto.conf'),
      [
        'listener ' + port + ' 127.0.0.1',
        'certfile ' + join(dir, 'broker.pem'),
        'keyfile ' + join(dir, 'broker.key'),
        'cafile ' + join(dir, 'ca.pem'),
        'persistence false',
        'require_certificate true',
        'use_identity_as_username true',
        'allow_anonymous false',
        'acl_file ' + join(dir, 'acl'),
      ].join('\n') + '\n',
    );
    let logs = '';
    function startBroker() {
      const child = spawn(broker, ['-c', join(dir, 'mosquitto.conf')], { stdio: ['ignore', 'ignore', 'pipe'] });
      child.stderr.on('data', (c) => (logs += c));
      const done = once(child, 'exit');
      return async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        await done;
      };
    }
    let stopBroker = startBroker();
    const servers = [];
    const nodePaths = [join(dir, 'node-a.json'), join(dir, 'node-b.json')];
    const read = (name) => readFileSync(join(dir, name));
    const token = randomBytes(32).toString('base64url');
    writeFileSync(
      join(dir, 'grants.json'),
      JSON.stringify([
        {
          ...f.clerk,
          tokenSha256: createHash('sha256').update(token).digest('hex'),
          certificateFingerprint256: new X509Certificate(read('clerk.pem')).fingerprint256,
          validFrom: new Date(Date.now() - 10_000).toISOString(),
          validUntil: new Date(Date.now() + 60_000).toISOString(),
        },
      ]),
      { mode: 0o600 },
    );
    const send = async (op) => {
      const client = { port: servers[0].address().port, directory: dir, bearer: token };
      const body = JSON.stringify(f.command(op));
      const { status } = await httpsCall(
        client,
        'POST',
        '/commands',
        body,
        { 'content-type': 'application/json' },
        'clerk',
      );
      assert.equal(status, 200);
    };
    try {
      await waitFor(
        () => logs.includes('running'),
        () => logs,
      );
      for (const [i, local, remote] of [
        [0, 'a', 'b'],
        [1, 'b', 'a'],
      ]) {
        const c = f.configs[i].venueSync;
        const pem = (key, type) => key.export({ type, format: 'pem' });
        writeFileSync(join(dir, local + '-sign.key'), pem(c.privateKey, 'pkcs8'), { mode: 0o600 });
        const peer = [...c.peers.values()][0];
        writeFileSync(join(dir, remote + '-sign.pub'), pem(peer.publicKey, 'spki'));
        const filename = join(dir, local + '.json');
        writeFileSync(
          filename,
          JSON.stringify({
            workspaceId: f.workspaceId,
            meetId: f.meetId,
            nodeId: c.self.id,
            storeEpoch: c.self.epoch,
            broker: 'mqtts://127.0.0.1:' + port,
            signingKeyFile: local + '-sign.key',
            caFile: 'ca.pem',
            certificateFile: local + '.pem',
            keyFile: local + '.key',
            peers: [
              {
                nodeId: peer.id,
                storeEpoch: peer.epoch,
                publicKeyFile: remote + '-sign.pub',
                sendCaseRegister: peer.send,
                receiveCaseRegister: peer.receive,
              },
            ],
          }),
        );
        writeFileSync(
          nodePaths[i],
          JSON.stringify({
            ...f.configs[i],
            profileId: randomUUID(),
            nodeId: c.self.id,
            ownerEpoch: randomUUID(),
            host: '127.0.0.1',
            port: 0,
            uploadLifetimeMs: 60000,
            key: 'api.key',
            cert: 'api.pem',
            ca: 'ca.pem',
            grants: 'grants.json',
            venueSync: filename,
          }),
        );
        if (i === 0) {
          const venue = JSON.parse(readFileSync(filename, 'utf8'));
          const endpoint = 'wss://venue.example/mqtt';
          writeFileSync(filename, JSON.stringify({ ...venue, broker: endpoint }));
          assert.equal(readVenueConfig(filename, f.configs[i]).broker, endpoint);
          for (const broker of ['ws://venue.example/mqtt', 'mqtts://venue.example/mqtt', endpoint + '?token=1']) {
            writeFileSync(filename, JSON.stringify({ ...venue, broker }));
            assert.throws(() => readVenueConfig(filename, f.configs[i]), /broker/i);
          }
          for (const conflict of [{ workspaceId: randomUUID() }, { meetId: randomUUID() }]) {
            writeFileSync(filename, JSON.stringify({ ...venue, peers: [{ ...venue.peers[0], ...conflict }] }));
            assert.throws(() => readVenueConfig(filename, f.configs[i]), /peer belongs to another workspace or meet/i);
            assert.throws(() => startNode(nodePaths[i]), /peer belongs to another workspace or meet/i);
            assert.equal(existsSync(f.configs[i].database), false);
          }
          writeFileSync(
            filename,
            JSON.stringify({
              ...venue,
              peers: [{ ...venue.peers[0], workspaceId: f.workspaceId, meetId: f.meetId }],
            }),
          );
        }
        const server = startNode(nodePaths[i]);
        servers.push(server);
        await once(server, 'listening');
        if (i === 0) {
          await send('RecordCaseReceipt');
          await waitFor(
            () => logs.includes(f.A.id),
            () => logs,
          );
          assert.deepEqual(venueStatus(nodePaths[0]).receipts, []);
        }
      }
      await waitFor(
        () => venueStatus(nodePaths[0]).receipts[0]?.persistedThrough === '1',
        () => logs,
      );
      await stopBroker();
      await send('RecordPartySubmission');
      assert.equal(venueStatus(nodePaths[0]).receipts[0].persistedThrough, '1');
      assert.deepEqual(
        venueStatus(nodePaths[1], { peer: f.A.id }).records.map((row) => row.caseRevision),
        ['1'],
      );
      stopBroker = startBroker();
      await waitFor(
        () => venueStatus(nodePaths[0]).receipts[0]?.persistedThrough === '2',
        () => logs,
      );
      assert.deepEqual(
        venueStatus(nodePaths[1], { peer: f.A.id }).records.map((row) => row.caseRevision),
        ['1', '2'],
      );
      await send('RecordAppealReceipt');
      await waitFor(
        () => venueStatus(nodePaths[0]).receipts[0]?.persistedThrough === '3',
        () => logs,
      );
      const appeal = venueStatus(nodePaths[1], { peer: f.A.id, after: '2' }).records[0];
      assert.equal(appeal.caseId, f.command('RecordAppealReceipt').payload.caseId);
      assert.deepEqual(Object.keys(appeal).sort(), [
        'caseDigest',
        'caseId',
        'caseRevision',
        'receiptNumber',
        'seq',
        'type',
      ]);
      // Read-only modes must start even when the configured production exchange credentials are unavailable.
      const receiver = servers.pop();
      const stoppedReceiver = once(receiver, 'close');
      receiver.close();
      await stoppedReceiver;
      const readOnly = JSON.parse(readFileSync(nodePaths[1], 'utf8'));
      for (const mode of ['RECOVERY', 'REPLAY']) {
        writeFileSync(
          nodePaths[1],
          JSON.stringify({
            ...readOnly,
            mode,
            profileId: randomUUID(),
            key: 'inspection.key',
            cert: 'inspection.pem',
            venueSync: 'missing-production-credentials.json',
          }),
        );
        const server = startNode(nodePaths[1]);
        servers.push(server);
        await once(server, 'listening');
        const stopped = once(server, 'close');
        server.close();
        await stopped;
        servers.pop();
      }
    } finally {
      await Promise.all(
        servers.map(async (server) => {
          const stopped = once(server, 'close');
          server.close();
          await stopped;
        }),
      );
      await stopBroker();
    }
  },
);

async function waitFor(predicate, diagnostic) {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out: ' + diagnostic());
    await delay(40);
  }
}

test('records, notices and receipts all belong to the negotiated delivery window', (t) => {
  const f = context(t);
  for (const { venueSync } of f.configs)
    for (const peer of venueSync.peers.values())
      Object.assign(peer, { liveCaseNotices: true, batchCaseRegister: true });
  const n = network(f);
  f.submit('RecordCaseReceipt');
  n.start();
  const record = n.pop('record', false);
  const noticeCount = () => f.stores[1].db.prepare('SELECT count(*) AS n FROM venue_notice_heads').get().n;
  const fields = ['syncSessionId', 'windowId', 'sourceStreamId'];
  for (const key of fields) {
    const previous = { ...record.body, [key]: randomUUID() };
    for (const kind of ['notice', 'record'])
      n.route({ i: 0, ...encodeFrame(f.configs[0].venueSync, f.B, kind, previous) });
    assert.equal(noticeCount(), 0, key);
    assert.equal(f.stores[1].venue.frontier(f.A), 0n, key);
    assert.equal(n.frames.length, 0, key);
  }
  n.route({ i: 0, ...encodeFrame(f.configs[0].venueSync, f.B, 'notice', record.body) });
  assert.equal(noticeCount(), 1);
  n.route(record);
  assert.equal(f.stores[1].venue.frontier(f.A), 1n);
  const receipt = n.pop('receipt', false);
  for (const key of fields) {
    const previous = { ...receipt.body, [key]: randomUUID() };
    n.route({ i: 1, ...encodeFrame(f.configs[1].venueSync, f.A, 'receipt', previous) });
    assert.equal(f.stores[0].venue.ack(f.A, f.B), null, key);
  }
  n.route(receipt);
  assert.equal(f.stores[0].venue.ack(f.A, f.B).persistedThrough, '1');
});

test('creates a fresh window for record 65 and ignores delivery outside negotiated windows', (t) => {
  const f = context(t),
    venue = f.stores[0].venue;
  for (let i = 1; i <= 65; i++) {
    venue.enqueue({ caseId: randomUUID(), receiptNumber: randomUUID(), caseRevision: '1', caseDigest: digest({ i }) });
  }
  const n = network(f);
  n.start();
  let prior;
  for (let i = 1; i <= 64; i++) {
    const sent = n.pop('record');
    assert.equal(sent.body.seq, String(i));
    prior = n.pop('receipt');
  }
  assert.equal(f.stores[1].venue.frontier(f.A), 64n);
  n.start();
  const last = n.pop('record');
  assert.notEqual(last.body.windowId, prior.body.windowId);
  n.route(prior);
  n.pop('receipt');
  assert.equal(venue.ack(f.A, f.B).fromSeq, '65');
  assert.equal(f.stores[1].venue.frontier(f.A), 65n);
});

test('matches independently calculated stream, capability, event and manifest digests', (t) => {
  const f = context(t),
    venue = f.stores[0].venue;
  const id = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
  const sender = { id: id(3), epoch: id(5) },
    receiver = { id: id(4), epoch: id(6) };
  const marker = {
    type: 'CASE_REGISTER',
    caseId: id(7),
    receiptNumber: id(8),
    caseRevision: '1',
    caseDigest: 'sha256:' + 'ab'.repeat(32),
  };
  const eventDigest = 'sha256:d1961154a5d6265dcc34d206e157230e894f58973e6cc2b0566fd9318d090dee';
  assert.equal(digest(marker), eventDigest);
  venue.config = { ...venue.config, workspaceId: id(1), meetId: id(2) };
  assert.equal(streamId(id(1), id(2), id(3)), 'c7cb6cc3-1d63-8814-adbc-39da9073ee23');
  assert.equal(
    digest({ profile: 'saika.venue.case-register.v1', wireMajor: 3, windowLimit: 64 }),
    'sha256:a846f158857246f2bb60b76bff7375a4f02e1fbd6dbe768b46d977d353965ffc',
  );
  venue.insert(sender, 1n, marker, eventDigest);
  assert.equal(
    venue.checkpoint(sender, receiver, 1n, 1n),
    'sha256:ddb52c46c13932e1340e149e4785294acea50504acf758eeb176ace493312341',
  );
  for (const seq of [10n, 9n]) {
    const record = { ...marker, caseRevision: String(seq) };
    venue.insert(sender, seq, record, digest(record));
  }
  assert.equal(
    venue.checkpoint(sender, receiver, 9n, 10n),
    'sha256:26a0d794b47d6fdb4287766588602fe0980d659c585b8874244a26d1df451c50',
  );
});

test('verifies the independent Ed25519 wire vector with its typed envelope', () => {
  const { envelope, publicKeyPem, topic } = signatureVector;
  const config = {
    workspaceId: envelope.workspaceId,
    meetId: envelope.meetId,
    self: { id: envelope.receiverId, epoch: envelope.receiverStoreEpoch },
    peers: new Map([
      [
        envelope.senderId,
        { id: envelope.senderId, epoch: envelope.senderStoreEpoch, publicKey: createPublicKey(publicKeyPem) },
      ],
    ]),
  };
  const decoded = decodeFrame(config, topic, Buffer.from(JSON.stringify(envelope)));
  assert.deepEqual(decoded.body, envelope.body);
  // The signature is read exactly: another base64url text of the same bytes is refused.
  const loose = { ...envelope, signature: looseBits(envelope.signature) };
  assert.throws(() => decodeFrame(config, topic, Buffer.from(JSON.stringify(loose))), /Invalid venue signature/);
});

test('compares a rolled-back office sender with independently received case markers for the same origin', async (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const n = network(f);
  n.start();
  n.pop('record');
  n.pop('receipt');
  const sender = join(f.dir, 'sender-backup'),
    peer = join(f.dir, 'peer-backup'),
    earlyPeer = join(f.dir, 'early-peer'),
    later = join(f.dir, 'later-sender');
  const oldPin = (await createArchive(f.configs[0].database, sender)).file.sha256;
  await createArchive(f.configs[1].database, earlyPeer);
  f.submit('RecordPartySubmission');
  const laterNetwork = network(f);
  laterNetwork.start();
  laterNetwork.pop('record');
  laterNetwork.pop('receipt');
  const peerPin = (await createArchive(f.configs[1].database, peer)).file.sha256;
  await createArchive(f.configs[0].database, later);
  const check = (a, b, nodeId = f.A.id, epoch = f.A.epoch, senderSha256, receiverSha256) =>
    compareVenueOrigin(a, b, { nodeId, epoch, senderSha256, receiverSha256 });
  const result = await check(sender, peer, f.A.id, f.A.epoch, oldPin, peerPin);
  const origin = { nodeId: f.A.id, epoch: f.A.epoch, receiverSha256: peerPin };
  const verified = await compareVenueOrigin(later, peer, { ...origin, publicKey: f.A.publicKey });
  assert.equal(verified.receiver.verifiedReceivedMarkers, '2');
  await assert.rejects(compareVenueOrigin(later, peer, { ...origin, publicKey: f.B.publicKey }), /signing key/i);
  assert.equal(result.state, 'RECEIVER_HAS_LATER_MARKERS');
  assert.equal(result.commonThrough, '1');
  assert.deepEqual(result.remaining, { first: '2', last: '2' });
  assert.equal(result.sender.identity.nodeId, f.A.id);
  assert.equal(result.receiver.identity.nodeId, f.B.id);
  assert.equal(result.sourceStreamId, streamId(f.workspaceId, f.meetId, f.A.id));
  assert.equal((await check(later, peer)).state, 'MATCH');
  const ahead = await check(later, earlyPeer);
  assert.equal(ahead.state, 'SENDER_HAS_LATER_MARKERS');
  assert.deepEqual(ahead.remaining, { first: '2', last: '2' });
  await assert.rejects(check(peer, sender), /sender|receiver/i);
  await assert.rejects(check(sender, peer, f.A.id, randomUUID()), /origin/i);
  await assert.rejects(check(sender, peer, f.A.id, f.A.epoch, peerPin, oldPin), /digest/i);
});

test('reports gaps and conflicting histories without assuming that matching sequence numbers prove agreement', async (t) => {
  const f = context(t);
  f.submit('RecordCaseReceipt');
  const source = join(f.dir, 'source');
  await createArchive(f.configs[0].database, source);
  const receiver = f.stores[1].venue;
  const marker = {
    type: 'CASE_REGISTER',
    caseId: randomUUID(),
    receiptNumber: randomUUID(),
    caseRevision: '1',
    caseDigest: digest({ copy: 1 }),
  };
  receiver.insert(f.A, 3n, marker, digest(marker));
  const snapshot = async (name) => {
    const destination = join(f.dir, name);
    await createArchive(f.configs[1].database, destination);
    return compareVenueOrigin(source, destination, { nodeId: f.A.id, epoch: f.A.epoch });
  };
  const gap = await snapshot('gap');
  assert.equal(gap.state, 'INCOMPLETE_SEQUENCE');
  assert.equal(gap.commonThrough, '0');
  assert.equal(gap.receiver.highestStored, '3');
  const differing = { ...marker, caseRevision: '2' };
  receiver.insert(f.A, 1n, differing, digest(differing));
  const conflict = await snapshot('conflict');
  assert.equal(conflict.state, 'CONFLICTING_PREFIX');
  assert.equal(conflict.commonThrough, null);
});

for (const result of ['success', 'refusal']) {
  test(`a late subscription ${result} belongs only to the previous connection`, (t) => {
    const f = context(t);
    f.submit('RecordCaseReceipt');
    const subscriptions = [];
    const published = [];
    const store = f.stores[0];
    const status = () => store.db.prepare('SELECT state FROM venue_transport_status').get().state;
    const client = Object.assign(new EventEmitter(), {
      connected: true,
      options: {},
      stream: { destroy: t.mock.fn() },
      subscribe: (_channels, _options, done) => subscriptions.push(done),
      publish: (topic) => published.push(topic.split('/').at(-1)),
      end() {},
    });
    const service = startVenueSync(store.venue, () => client);
    try {
      client.emit('connect');
      client.connected = false;
      client.emit('close');
      client.emit('reconnect');
      client.connected = true;
      client.emit('connect');
      const delay = client.options.reconnectPeriod;
      subscriptions[0](null, [{ qos: result === 'success' ? 1 : 128 }]);
      assert.equal(client.stream.destroy.mock.callCount(), 0);
      assert.equal(client.options.reconnectPeriod, delay);
      assert.equal(status(), 'DISCONNECTED');
      assert.deepEqual(published, []);

      subscriptions[1](null, [{ qos: 1 }]);
      assert.equal(status(), 'CONNECTED');
      assert.deepEqual(published, ['hello']);
      subscriptions[1](new Error('Already settled'));
      assert.equal(client.stream.destroy.mock.callCount(), 0);
      assert.equal(status(), 'CONNECTED');
    } finally {
      service.close();
    }
  });
}

for (const kind of ['refused', 'threw']) {
  test(`a current subscription that ${kind} closes its stream and may be retried`, (t) => {
    const f = context(t);
    const warning = t.mock.method(console, 'error', () => {});
    let attempt = 0;
    const client = Object.assign(new EventEmitter(), {
      connected: true,
      options: {},
      stream: { destroy: t.mock.fn() },
      subscribe(_channels, _options, done) {
        if (++attempt > 1) return done(null, [{ qos: 1 }]);
        if (kind === 'threw') throw new Error('Subscription not sent');
        done(null, [{ qos: 128 }]);
      },
      end() {},
    });
    const store = f.stores[0];
    const status = () => store.db.prepare('SELECT state FROM venue_transport_status').get().state;
    const service = startVenueSync(store.venue, () => client);
    try {
      client.emit('connect');
      assert.equal(client.stream.destroy.mock.callCount(), 1);
      assert.equal(warning.mock.callCount(), 1);
      assert.notEqual(status(), 'CONNECTED');
      client.emit('close');
      client.emit('connect');
      assert.equal(status(), 'CONNECTED');
    } finally {
      service.close();
    }
  });
}

test('office broker retry periods grow with jitter, cap at 30 s and reset only after subscription', (t) => {
  const f = context(t);
  t.mock.method(Math, 'random', () => 0.5);
  let opts;
  let subscribed;
  const client = Object.assign(new EventEmitter(), {
    connected: true,
    subscribe(_channels, _options, done) {
      subscribed = done;
    },
    end() {},
  });
  const service = startVenueSync(f.stores[0].venue, (_url, options) => {
    opts = client.options = options;
    return client;
  });
  try {
    assert.equal(opts.reconnectPeriod, 1500);
    for (const expected of [3000, 6000, 12000, 22500, 22500]) {
      client.emit('reconnect');
      assert.equal(opts.reconnectPeriod, expected);
    }
    client.emit('connect');
    assert.equal(opts.reconnectPeriod, 22500);
    subscribed(null, [{ qos: 1 }]);
    assert.equal(opts.reconnectPeriod, 1500);
    t.mock.method(Math, 'random', () => 0);
    client.emit('reconnect');
    assert.equal(opts.reconnectPeriod, 2000);
  } finally {
    service.close();
  }
});
