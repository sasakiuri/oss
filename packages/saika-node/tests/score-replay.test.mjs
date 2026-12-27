// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { openReplay, replayRequest, readReplay } from '../src/records/replay/score-replay-store.mjs';
import { createDesk } from '../src/score-replay-desk.mjs';
import { wireRecordLimit } from '../src/wire.mjs';

import { externalSheet, replayPlan, signReplay } from './support/replay-plan.mjs';
import { testDirectory } from './support/work-dir.mjs';

function setup(t, external = false) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const { paper, frames, document: sheet } = replayPlan([1, 2], [0, 1]);
  const { workspaceId, venueId, cellId, policyId, planId } = paper;
  const session = { dir: testDirectory(t, 'replay'), bootId: randomUUID() };
  if (external) externalSheet(paper, sheet);
  const { plan, register } = signReplay(db, paper, frames);
  const request = (operation, payload, revision, targetId = cellId) => ({
    schemaVersion: '3.0',
    commandId: randomUUID(),
    workspaceId,
    operation,
    targetId,
    payload,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    ...(revision !== undefined && { expectedControlRevision: String(revision) }),
  });
  const send = (cmd) => replayRequest(db, Buffer.from(JSON.stringify(cmd)), session);
  return {
    register,
    archive: () => String(db.prepare('SELECT file FROM replay_archive').get()?.file),
    session,
    sheet,
    plan,
    send,
    request,
    create: request('CreateCell', { planId, policyId }),
    view: () => readReplay(db, session),
    cellId,
    venueId,
  };
}

const cli = fileURLToPath(new URL('../src/score-replay.mjs', import.meta.url));

test('import checks the complete archive before reserving a new review directory', (t) => {
  const { register, archive, view } = setup(t);
  register();
  const root = testDirectory(t, 'replay-import');
  const file = join(root, 'archive.json');
  const dir = join(root, 'review');
  const run = () => spawnSync(process.execPath, [cli, 'import', dir, file], { encoding: 'utf8' });
  const bad = JSON.parse(archive());
  bad.plans[0].frames[0].revision++;
  writeFileSync(file, JSON.stringify(bad));
  const changed = run();
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /REPLAY_FRAME_CHANGED/);
  assert.equal(existsSync(dir), false);

  writeFileSync(file, Buffer.alloc(wireRecordLimit + 1, 32));
  const large = run();
  assert.equal(large.status, 1);
  assert.match(large.stderr, /wire size limit/);
  assert.equal(existsSync(dir), false);

  writeFileSync(file, archive());
  const retried = run();
  assert.equal(retried.status, 0, retried.stderr);
  assert.deepEqual(JSON.parse(retried.stdout), view());
  assert.match(run().stderr, /EEXIST/);
  const existing = spawnSync(process.execPath, [cli, 'view', dir], { encoding: 'utf8' });
  assert.equal(existing.status, 0, existing.stderr);
  assert.deepEqual(JSON.parse(existing.stdout), view());
});

test('opening an uninitialized review does not create a blank database', (t) => {
  const dir = testDirectory(t, 'replay-empty');
  const child = spawnSync(process.execPath, [cli, 'serve', dir], { input: '', encoding: 'utf8' });
  assert.equal(child.status, 1);
  assert.equal(child.stdout, '');
  assert.equal(existsSync(join(dir, 'score-replay.sqlite')), false);
});

test('submit bounds files and multiline stdin by bytes before reserving a request ID', (t) => {
  const { register, archive, create } = setup(t);
  register();
  const root = testDirectory(t, 'replay-submit');
  const dir = join(root, 'review');
  const file = join(root, 'record.json');
  writeFileSync(file, archive());
  const imported = spawnSync(process.execPath, [cli, 'import', dir, file], { encoding: 'utf8' });
  assert.equal(imported.status, 0, imported.stderr);

  const args = [cli, 'submit', dir];
  const request = Buffer.from(JSON.stringify(create, null, 2));
  const full = Buffer.concat([request, Buffer.alloc(wireRecordLimit - request.length, 32)]);
  const large = Buffer.concat([full, Buffer.from(' ')]);
  writeFileSync(file, large);
  for (const child of [
    spawnSync(process.execPath, [...args, file], { encoding: 'utf8' }),
    spawnSync(process.execPath, args, { input: large, encoding: 'utf8' }),
  ]) {
    assert.equal(child.status, 1);
    assert.match(child.stderr, /wire size limit/);
  }

  const accepted = spawnSync(process.execPath, args, { input: full, encoding: 'utf8' });
  assert.equal(accepted.status, 0, accepted.stderr);
  const result = JSON.parse(accepted.stdout);
  assert.equal(result.commandId, create.commandId);
  assert.equal(result.replayed, undefined);
  writeFileSync(file, full);
  const retry = spawnSync(process.execPath, [...args, file], { encoding: 'utf8' });
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(JSON.parse(retry.stdout), { ...result, replayed: true });
});

test('serve rejects invalid bytes and oversized lines without reserving a request ID or losing the next line', (t) => {
  const dir = join(testDirectory(t, 'replay-lines'), 'review');
  const { paper, frames } = replayPlan([1], [0]);
  const { db } = openReplay(dir, { create: true });
  try {
    signReplay(db, paper, frames).register();
  } finally {
    db.close();
  }
  const request = Buffer.from(
    JSON.stringify({
      schemaVersion: '3.0',
      commandId: randomUUID(),
      workspaceId: paper.workspaceId,
      operation: 'RequestStop',
      targetId: paper.venueId,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      payload: { scope: { kind: 'VENUE', id: paper.venueId }, stopId: randomUUID(), reason: '訂正待ち' },
    }),
  );
  const malformed = Buffer.from(request);
  malformed[malformed.indexOf('訂')] = 0xff;
  const full = Buffer.concat([request, Buffer.alloc(wireRecordLimit - request.length, 32)]);
  const input = Buffer.concat([
    malformed,
    Buffer.from('\r\n'),
    full,
    Buffer.from(' \n'),
    full,
    Buffer.from('\r'),
    request,
  ]);
  const child = spawnSync(process.execPath, [cli, 'serve', dir], { input, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const replies = child.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(replies.length, 5);
  assert.equal(replies[1].code, 'INVALID_JSON');
  assert.equal(replies[2].code, 'INVALID_JSON');
  assert.equal(replies[3].saved.reason, '訂正待ち');
  assert.deepEqual(replies[4], { ...replies[3], replayed: true });
});

test('score review distinguishes the submitted observation from both display modes', (t) => {
  const { register, send, create, view } = setup(t);
  register();
  send(create);
  const cell = view().cells[0];
  assert.equal(cell.phase, 'MATCH');
  const row = cell.review[0];
  assert.equal(row.allowedMode, 'sighting');
  assert.equal(row.observedMode, 'sighting');
  assert.equal(row.displayMode, 'match');
  assert.equal(row.disposition, 'EXCLUDED');
  assert.equal(send(create).replayed, true);
});
test('a changed score frame cannot replace the signed copy', (t) => {
  const { plan, register } = setup(t);
  plan.frames[0].participants[0].shots[0].recorded = true;
  assert.throws(register, { code: 'REPLAY_FRAME_CHANGED' });
});
test('removing a single pause preserves the others and the older request cannot reactivate', (t) => {
  const { register, send, create, view, request, cellId, venueId } = setup(t);
  register();
  send(create);
  const stop = request('RequestStop', {
    scope: { kind: 'CELL', id: cellId },
    stopId: randomUUID(),
    reason: 'Correct the scorecard',
  });
  const second = request(
    'RequestStop',
    { scope: { kind: 'VENUE', id: venueId }, stopId: randomUUID(), reason: 'Missing return' },
    undefined,
    venueId,
  );
  send(stop);
  send(second);
  const before = view().cells[0];
  assert.equal(before.stops.length, 2);
  const clear = request(
    'ClearStop',
    {
      stopId: stop.payload.stopId,
      reason: 'Corrected sheet received',
      evidenceRefs: [{ kind: 'DOCUMENT', digest: digest(stop) }],
    },
    before.revision,
  );
  send(clear);
  assert.equal(send(stop).replayed, true);
  assert.equal(send({ ...stop, commandId: randomUUID() }).code, 'REPLAY_STOP_CLEARED');
  assert.equal(view().cells[0].state, 'PAUSED');
  assert.deepEqual(
    view().cells[0].stops.map((s) => s.stopId),
    [second.payload.stopId],
  );
});

test('the next score period needs the filed order and a closed predecessor', (t) => {
  const { register, plan, send, request, create, view } = setup(t);
  register();
  send(create);
  const { runId, lifecycleEpoch, steps } = plan.paper;
  const args = {
    runId,
    lifecycleEpoch,
    fromStepId: steps[0].stepId,
    toStepId: steps[1].stepId,
    planDigest: digest(plan.paper),
  };
  assert.equal(send(request('AdvanceStep', args, '1')).code, 'REPLAY_STEP_NOT_CLOSED');
  const ended = send(
    request('EndStep', { runId, lifecycleEpoch, stepId: steps[0].stepId, reason: 'Reviewed all originals' }, 1),
  );
  assert.ok(ended.saved);
  assert.equal(send(request('AdvanceStep', { ...args, planDigest: digest({}) }, '2')).code, 'REPLAY_PLAN_CONFLICT');
  assert.ok(send(request('AdvanceStep', args, '2')).saved);
  const cell = view().cells[0];
  assert.equal(cell.stepId, steps[1].stepId);
  assert.deepEqual(cell.closed, [ended.saved]);
});

test('score-replay-desk continues an opened sheet after its stop has cleared', (t) => {
  const { register, send, create, view, request, plan, session, sheet, cellId } = setup(t, true);
  register();
  send(create);
  writeFileSync(join(session.dir, plan.paper.sheet.sourceId + '.json'), JSON.stringify(sheet));
  const desk = createDesk([
    {
      read: () => {
        const { venueId, workspaceId, cells } = view();
        return { venueId, workspaceId, cell: cells[0] };
      },
      submit: send,
    },
  ]);
  function confirm() {
    desk.key('p');
    desk.key('s');
    return desk.key('y');
  }
  assert.match(confirm(), /OPENED_SCORE_REVIEW/);
  const stop = request('RequestStop', {
    scope: { kind: 'CELL', id: cellId },
    stopId: randomUUID(),
    reason: 'Check the scorecard',
  });
  assert.ok(send(stop).saved);
  const clear = request(
    'ClearStop',
    {
      stopId: stop.payload.stopId,
      reason: 'Scorecard confirmed',
      evidenceRefs: [{ kind: 'DOCUMENT', digest: digest(stop) }],
    },
    view().cells[0].revision,
  );
  assert.ok(send(clear).saved);
  assert.equal(view().cells[0].state, 'PAUSED');
  assert.match(confirm(), /CONTINUED_SCORE_REVIEW/);
  assert.equal(view().cells[0].state, 'ACTIVE');
});

test('a signed external score sheet is required again before its first frame can be read', (t) => {
  const { register, send, create, view, request, plan, session, sheet } = setup(t, true);
  register();
  send(create);
  const initial = view().cells[0];
  assert.equal(initial.state, 'PLANNED');
  assert.deepEqual(initial.review, []);
  const { runId, stepId, planDigest, lifecycleEpoch } = initial;
  const args = { runId, stepId, planDigest, lifecycleEpoch };
  const prepare = () => send(request('PrepareStep', args, initial.revision)).saved;
  assert.equal(prepare().blockingConditions.length, 1);
  writeFileSync(join(session.dir, plan.paper.sheet.sourceId + '.json'), JSON.stringify(sheet));
  const ready = prepare();
  assert.equal(ready.blockingConditions.length, 0);
  const display = () =>
    send(request('AuthorizeStep', { ...args, readinessToken: ready.readinessToken }, initial.revision));
  rmSync(join(session.dir, plan.paper.sheet.sourceId + '.json'));
  assert.equal(display().code, 'REPLAY_SCORE_SHEET_MISSING');
  assert.deepEqual(view().cells[0].review, []);
});
