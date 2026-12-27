// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  enrollSharedSimulator,
  openSimulatorClaims,
  operateSimulatorRegistry,
} from '../src/records/personal/simulator-registry.mjs';

import { unpadded } from './support/signature-text.mjs';
import { testDirectory, workDirectory } from './support/work-dir.mjs';

function pair(t) {
  const dir = workDirectory('simulator');
  const db = new DatabaseSync(':memory:');
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  db.exec('CREATE TABLE solo_capture(seq INTEGER PRIMARY KEY); CREATE TABLE solo_history(seq INTEGER PRIMARY KEY)');
  const config = {
    profile: 'solo',
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    nodeId: randomUUID(),
    profileId: randomUUID(),
    attemptId: randomUUID(),
    segmentId: randomUUID(),
    bindingId: randomUUID(),
    device: {
      kind: 'SIMULATOR',
      sourceInstanceId: randomUUID(),
      sourceGeneration: randomUUID(),
      streamId: randomUUID(),
    },
  };
  config.sharedSource = enrollSharedSimulator(dir, config, writeFileSync);
  const claims = openSimulatorClaims(db, config, dir);
  const registry = (action, arg) =>
    operateSimulatorRegistry(
      join(dir, 'registry'),
      action,
      typeof arg === 'object' ? Buffer.from(JSON.stringify(arg)) : arg,
    );
  const submit = (value) => registry('submit', value);
  const receive = (response) => registry('receive', { response });
  const command = (operation, targetId, payload) => ({
    schemaVersion: '3.0',
    workspaceId: config.workspaceId,
    commandId: randomUUID(),
    operation,
    targetId,
    payload,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  const resourceId = config.device.sourceInstanceId;
  const request = command('ClaimResource', resourceId, {
    resourceId,
    ownerCellId: randomUUID(),
    requestedGeneration: '1',
  });
  function apply(packet) {
    const id = randomUUID();
    claims.apply(id, packet);
    return JSON.parse(db.prepare('SELECT response FROM simulator_claim_receipts WHERE delivery=?').get(id).response);
  }
  return { registry, request, submit, apply, receive, command, db, claims };
}

test('checks the exact claim expiry at submission and at the independent reading', (t) => {
  const { request, submit, apply, receive } = pair(t);
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  request.expiresAt = new Date(now).toISOString().replace('Z', '1Z');
  const first = submit(request);
  assert.equal(first.phase, 'CHECKING');
  assert.equal(receive(apply(first.packet)).phase, 'AWAITING_CAPTURE');
});

test('refuses a reading received after the fractional expiry', (t) => {
  const { request, submit, apply, receive } = pair(t);
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  request.expiresAt = new Date(now).toISOString().replace('Z', '1Z');
  const first = submit(request);
  assert.equal(first.phase, 'CHECKING');
  t.mock.timers.setTime(now + 1);
  assert.equal(receive(apply(first.packet)).code, 'COMMAND_EXPIRED');
});

test('a retry cannot replace the registered owner or use an unsigned receipt', (t) => {
  const { registry, request, submit, apply, receive, db } = pair(t);
  const first = submit(request);
  const other = { ...request, payload: { ...request.payload, ownerCellId: randomUUID() } };
  assert.throws(() => submit(other), { code: 'COMMAND_ID_CONFLICT' });
  assert.equal(submit({ ...other, commandId: randomUUID() }).code, 'SIMULATOR_CLAIM_PENDING');
  assert.throws(() => apply({ ...first.packet, nonce: randomUUID() }), { code: 'SIMULATOR_MESSAGE_UNVERIFIED' });
  const check = apply(first.packet);
  const issue = receive(check);
  assert.throws(() => receive(check), { code: 'SIMULATOR_RECEIPT_MISMATCH' });
  const lost = apply(issue.packet);
  const query = registry('query', request.commandId);
  assert.equal(query.packet.claim, null);
  assert.deepEqual(receive(apply(query.packet)).receipt.head, lost.head);
  assert.equal(receive(lost).replayed, true);
  assert.throws(() => receive({ ...lost, head: null }), { code: 'SIMULATOR_MESSAGE_UNVERIFIED' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM simulator_claim_events').get().n, 1);
});

test('a score file needs a confirmed assignment to the enrolled attempt and virtual station', (t) => {
  const { request, submit, apply, receive, command, claims } = pair(t);
  const issue = receive(apply(submit(request).packet));
  const { claim, receipt } = receive(apply(issue.packet));
  const stationId = randomUUID();
  const sample = { claimId: claim.claimId, cellId: claim.ownerCellId, stationId, sequence: '1' };
  assert.throws(() => claims.owner(sample), { code: 'SIMULATOR_BINDING_REQUIRED' });
  const payload = {
    claimId: claim.claimId,
    captureAckId: receipt.head.receiptId,
    bindingSegment: receipt.head.segment,
  };
  const bind = { ...command('ConfirmBinding', stationId, payload), expectedControlRevision: '0' };
  assert.equal(
    submit({ ...bind, commandId: randomUUID(), payload: { ...payload, captureAckId: randomUUID() } }).code,
    'SIMULATOR_BINDING_CONFLICT',
  );
  assert.equal(
    submit({ ...bind, commandId: randomUUID(), expectedControlRevision: '1' }).code,
    'SIMULATOR_BINDING_CONFLICT',
  );
  const assigned = receive(apply(submit(bind).packet));
  assert.equal(assigned.receipt.head.stationId, stationId);
  assert.equal(claims.owner(sample).segment.segmentId, payload.bindingSegment.segmentId);
  assert.throws(() => claims.owner({ ...sample, stationId: randomUUID() }), { code: 'SIMULATOR_BINDING_REQUIRED' });
  assert.equal(submit({ ...bind, commandId: randomUUID() }).code, 'SIMULATOR_BINDING_CONFLICT');
});

test('simulator requests and receipts accept any base64 text that decodes to their signatures', (t) => {
  const { request, submit, apply, receive } = pair(t);
  const { packet } = submit(request);
  const check = apply({ ...packet, signature: unpadded(packet.signature) });
  const issue = receive({ ...check, signature: unpadded(check.signature) });
  assert.ok(issue.packet);
  assert.throws(() => apply({ ...issue.packet, signature: unpadded(packet.signature) }), {
    code: 'SIMULATOR_MESSAGE_UNVERIFIED',
  });
});

test('the registry tool reads a submitted command or receipt as a bounded regular local file', (t) => {
  const dir = testDirectory(t, 'simulator-cli');
  const folder = join(dir, 'command.json');
  mkdirSync(folder);
  const large = join(dir, 'receipt.json');
  writeFileSync(large, JSON.stringify({ padding: 'x'.repeat(256 * 1024) }));
  const tool = fileURLToPath(new URL('../src/simulator-registry.mjs', import.meta.url));
  for (const [action, file, message] of [
    ['submit', folder, 'Expected a local JSON file.'],
    ['receive', large, 'The local JSON file exceeds the wire size limit.'],
  ]) {
    const run = spawnSync(process.execPath, [tool, action, join(dir, 'registry'), file], { encoding: 'utf8' });
    assert.equal(run.status, 1, action);
    assert.equal(run.stderr.trim(), message, action);
  }
});
