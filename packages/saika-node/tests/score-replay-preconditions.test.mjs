// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The order in which a score replay refuses a request. A refused request records a single code, so when two
// checks fail at once the earlier one decides what the reviewer is told. These cases fix that order for the
// checks shared by several operations and for the paths where one operation ends in another's checks.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { readReplay, readReplayRequest, replayRequest } from '../src/records/replay/score-replay-store.mjs';

import { dayReview, dayWindow, externalSheet, replayPlan, signReplay } from './support/replay-plan.mjs';
import { testDirectory } from './support/work-dir.mjs';

const later = () => new Date(Date.now() + 60000).toISOString();
const earlier = () => new Date(Date.now() - 60000).toISOString();

/**
 * A registered replay of one cell with three frames in two steps (frames 0 and 1, then frame 2), signed by an
 * archive reviewer as in tests/score-replay.test.mjs. The cell is not created yet.
 * @param {import('node:test').TestContext} t
 * @param {{ sheet?: boolean, window?: boolean, cases?: boolean }} [options] `sheet` reads the scores from an
 *   external score sheet, `window` adds a next-day window to it, `cases` leaves one case open for the cell.
 */
function replay(t, { sheet = false, window = false, cases = false } = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const { paper, frames, frame, participantId, document } = replayPlan([1, 2, 3], [0, 2]);
  const { workspaceId, venueId, cellId } = paper;
  if (sheet) externalSheet(paper, document);
  if (window) paper.window = dayWindow();
  if (cases) paper.cases = [{ caseId: randomUUID(), participantId, attemptId: randomUUID() }];
  const { signed, register } = signReplay(db, paper, frames);
  register();
  const session = { dir: testDirectory(t, 'replay-order'), bootId: randomUUID() };
  const sheetFile = join(session.dir, frame.sourceId + '.json');
  /**
   * A command validated by the wire contract, for the cell unless `targetId` names another target.
   * @param {string} operation
   * @param {Record<string, any>} payload
   * @param {string} [expectedControlRevision]
   * @param {{ targetId?: string, expiresAt?: string }} [envelope]
   */
  const command = (operation, payload, expectedControlRevision, { targetId = cellId, expiresAt = later() } = {}) => ({
    schemaVersion: '3.0',
    commandId: randomUUID(),
    workspaceId,
    operation,
    targetId,
    payload,
    expiresAt,
    ...(expectedControlRevision !== undefined && { expectedControlRevision }),
  });
  /**
   * A request in the archive's own format.
   * @param {string} operation
   * @param {Record<string, any>} payload
   * @param {string} expectedControlRevision
   * @param {{ targetId?: string, expiresAt?: string }} [envelope]
   */
  const request = (operation, payload, expectedControlRevision, envelope) => ({
    format: 'saika.score-replay.v1',
    ...command(operation, payload, expectedControlRevision, envelope),
  });
  /**
   * @param {Record<string, any>} value
   * @param {object} [as] The review session, when it is not this replay's own.
   */
  const send = (value, as = session) => replayRequest(db, Buffer.from(JSON.stringify(value)), as);
  /**
   * The code recorded for a request that is read and refused.
   * @param {Record<string, any>} value
   * @param {object} [as]
   */
  const refusal = (value, as = session) => send(value, as).code;
  const revision = () => readReplay(db, session).cells[0].revision;
  const run = { runId: paper.runId, lifecycleEpoch: paper.lifecycleEpoch };
  const [first, second] = paper.steps.map((step) => step.stepId);
  const open = { ...run, stepId: first, planDigest: digest(paper) };
  return {
    paper,
    cellId,
    venueId,
    signed,
    command,
    request,
    send,
    refusal,
    revision,
    venueRevision: () => readReplay(db, session).venueRevision,
    create: () => send(command('CreateCell', { planId: paper.planId, policyId: paper.policyId })),
    /** @param {string} stopId @param {string} [targetId] */
    stop: (stopId = randomUUID(), targetId = cellId) =>
      send(
        command(
          'RequestStop',
          { stopId, scope: { kind: targetId === venueId ? 'VENUE' : 'CELL', id: targetId }, reason: 'Check' },
          undefined,
          { targetId },
        ),
      ),
    writeSheet: () => writeFileSync(sheetFile, JSON.stringify(document)),
    /** @param {unknown} review */
    writeDay: (review) =>
      writeFileSync(join(session.dir, cellId + '.day.json'), JSON.stringify({ review, signature: signed(review) })),
    removeSheet: () => rmSync(sheetFile),
    /** @param {number} position */
    next: (position) => ({ frameDigest: paper.frames[position] }),
    run,
    open,
    end: { ...run, stepId: first, reason: 'All frames reviewed' },
    advance: { ...run, fromStepId: first, toStepId: second, planDigest: digest(paper) },
    steps: { first, second },
  };
}

test('replay checks the full expiry instant before looking up a cell', (t) => {
  const w = replay(t);
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const expiresAt = new Date(now).toISOString().replace('Z', '1Z');
  const request = () => w.request('NextFrame', w.next(0), '1', { expiresAt });
  assert.equal(w.refusal(request()), 'REPLAY_UNKNOWN_CELL');
  t.mock.timers.setTime(now + 1);
  assert.equal(w.refusal(request()), 'COMMAND_EXPIRED');
});

test('a prepared score sheet keeps the exact exclusive expiry of the command that prepared it', (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const [fraction, delay, expected] of /** @type {const} */ ([
    ['1', 1, 'OPENED_SCORE_REVIEW'],
    ['000', 1, 'REPLAY_PREVIEW_EXPIRED'],
    ['1', 2, 'REPLAY_PREVIEW_EXPIRED'],
  ])) {
    t.mock.timers.setTime(now);
    const expiresAt = new Date(now + 1).toISOString().replace('Z', fraction + 'Z');
    const w = replay(t, { sheet: true });
    w.create();
    w.writeSheet();
    const preview = w.send(w.command('PrepareStep', w.open, '1', { expiresAt })).saved;
    assert.equal(preview.validUntil, expiresAt);
    t.mock.timers.setTime(now + delay);
    const result = w.send(w.command('AuthorizeStep', { ...w.open, readinessToken: preview.readinessToken }, '1'));
    assert.equal(result.saved?.action ?? result.code, expected);
  }
});

test('each operation is read in one request format, and a request outside both is refused unread', (t) => {
  const w = replay(t);
  const id = randomUUID;
  const elsewhere = { targetId: id(), expiresAt: earlier() };
  // Reaching the expiry check shows the request was read; an unknown target and a stale revision come later.
  for (const operation of ['NextFrame', 'FileCaseReview', 'FileScoreChange', 'ContinueScoreReview']) {
    assert.equal(w.refusal(w.request(operation, w.next(0), '9', elsewhere)), 'COMMAND_EXPIRED', operation);
    assert.throws(() => w.send(w.command(operation, w.next(0), '9')), { code: 'REPLAY_COMMAND_REQUIRED' });
  }
  const wire = {
    CreateCell: { planId: id(), policyId: id() },
    RequestStop: { stopId: id(), scope: { kind: 'CELL', id: id() }, reason: 'Check' },
    ClearStop: { stopId: id(), reason: 'Checked', evidenceRefs: [] },
    AdvanceStep: w.advance,
    CreateResumptionRun: {
      oldRunId: id(),
      newRunId: id(),
      decisionId: id(),
      newRuleManifestId: id(),
      newCollectionPlanId: id(),
    },
    EndStep: w.end,
    PrepareStep: w.open,
    AuthorizeStep: { ...w.open, readinessToken: 'score-replay:x' },
    ResumeStep: { ...w.open, readinessToken: 'score-replay:x' },
  };
  for (const [operation, payload] of Object.entries(wire)) {
    assert.equal(w.refusal(w.command(operation, payload, '9', elsewhere)), 'COMMAND_EXPIRED', operation);
    // The archive's format field is not part of a wire command.
    assert.throws(() => w.send(w.request(operation, payload, '9')), { code: 'INVALID_RECORD' });
  }
  const close = {
    meetId: id(),
    closeoutManifestDigest: digest(['closeout']),
    authorityEvidenceId: id(),
    unresolvedDispositionIds: [],
  };
  assert.throws(() => w.send(w.command('CloseMeet', close, undefined, elsewhere)), {
    code: 'REPLAY_COMMAND_REQUIRED',
  });
  assert.throws(() => w.send({ ...w.request('NextFrame', w.next(0), '1'), schemaVersion: '2.0' }), {
    code: 'REPLAY_COMMAND_REQUIRED',
  });
});

test('a request line that is not a replay request is read as a wire command, also when it is no JSON object', () => {
  // A line names no replay operation unless it parses as an object that does: the wire command reader answers it,
  // as it answers an array or a command of an unknown version.
  for (const [line, code] of [
    ['{', 'INVALID_JSON'],
    ['{"operation":', 'INVALID_JSON'],
    ['null', 'UNSUPPORTED_VERSION'],
    ['[]', 'UNSUPPORTED_VERSION'],
  ])
    assert.throws(() => readReplayRequest(Buffer.from(line)), { status: 400, code }, line);
});

test('only a creation names a cell that does not exist yet; other commands need the cell or the venue', (t) => {
  const w = replay(t);
  const elsewhere = { targetId: randomUUID() };
  const create = (payload, envelope) => w.refusal(w.command('CreateCell', payload, undefined, envelope));
  const plan = { planId: w.paper.planId, policyId: w.paper.policyId };
  assert.equal(create(plan, elsewhere), 'REPLAY_PLAN_CONFLICT');
  assert.equal(create(plan, { targetId: w.venueId }), 'REPLAY_PLAN_CONFLICT');
  assert.equal(create({ ...plan, policyId: randomUUID() }), 'REPLAY_PLAN_CONFLICT');
  assert.equal(w.refusal(w.request('NextFrame', w.next(0), '1')), 'REPLAY_UNKNOWN_CELL');
  assert.equal(w.refusal(w.command('EndStep', w.end, '1')), 'REPLAY_UNKNOWN_CELL');
  const stopId = randomUUID();
  const scope = { kind: 'CELL', id: elsewhere.targetId };
  assert.equal(
    w.refusal(w.command('RequestStop', { stopId, scope, reason: 'Check' }, undefined, elsewhere)),
    'REPLAY_UNKNOWN_CELL',
  );
  assert.equal(
    w.refusal(w.command('ClearStop', { stopId, reason: 'Checked', evidenceRefs: [] }, '1', elsewhere)),
    'REPLAY_UNKNOWN_CELL',
  );
  // An expired command is refused before its target is looked up.
  assert.equal(w.refusal(w.command('EndStep', w.end, '1', { ...elsewhere, expiresAt: earlier() })), 'COMMAND_EXPIRED');
  // The venue takes stops before any cell exists, and they pause a cell created later.
  assert.ok(w.stop(randomUUID(), w.venueId).saved);
  assert.equal(w.create().saved.status, 'PAUSED');
  assert.equal(w.refusal(w.command('CreateCell', plan)), 'REPLAY_PLAN_CONFLICT');
  // Only the stop commands accept the venue as their target.
  const venue = { targetId: w.venueId };
  assert.equal(w.refusal(w.command('EndStep', w.end, w.venueRevision(), venue)), 'REPLAY_UNKNOWN_CELL');
  assert.equal(w.refusal(w.request('NextFrame', w.next(0), w.venueRevision(), venue)), 'REPLAY_UNKNOWN_CELL');
});

test('a stop request checks its scope, then whether the stop was cleared, then whether it exists', (t) => {
  const w = replay(t);
  w.create();
  const stopId = randomUUID();
  /** @param {string} kind @param {string} scopeId @param {string} [targetId] */
  const ask = (kind, scopeId, targetId = w.cellId) =>
    w.refusal(
      w.command('RequestStop', { stopId, scope: { kind, id: scopeId }, reason: 'Check' }, undefined, { targetId }),
    );
  assert.equal(ask('VENUE', w.cellId), 'REPLAY_STOP_SCOPE');
  assert.equal(ask('CELL', randomUUID()), 'REPLAY_STOP_SCOPE');
  assert.equal(ask('CELL', w.venueId, w.venueId), 'REPLAY_STOP_SCOPE');
  assert.ok(w.stop(stopId).saved);
  assert.equal(ask('CELL', w.cellId), 'REPLAY_STOP_EXISTS');
  assert.equal(ask('VENUE', w.venueId, w.venueId), 'REPLAY_STOP_EXISTS');
  assert.equal(ask('VENUE', w.cellId), 'REPLAY_STOP_SCOPE');
  const evidenceRefs = [{ kind: 'DOCUMENT', digest: digest(['stop order']) }];
  assert.ok(w.send(w.command('ClearStop', { stopId, reason: 'Checked', evidenceRefs }, w.revision())).saved);
  assert.equal(ask('CELL', w.cellId), 'REPLAY_STOP_CLEARED');
  assert.equal(ask('CELL', randomUUID()), 'REPLAY_STOP_SCOPE');
});

test('clearing a stop checks the stop, then its evidence, then the revision of its own target', (t) => {
  const w = replay(t);
  w.create();
  const cellStop = randomUUID(),
    venueStop = randomUUID();
  w.stop(cellStop);
  w.stop(venueStop, w.venueId);
  const evidenceRefs = [{ kind: 'DOCUMENT', digest: digest(['stop order']) }];
  /** @param {string} stopId @param {unknown[]} refs @param {string} revision @param {string} [targetId] */
  const clear = (stopId, refs, revision, targetId = w.cellId) =>
    w.send(w.command('ClearStop', { stopId, reason: 'Checked', evidenceRefs: refs }, revision, { targetId }));
  assert.equal(clear(randomUUID(), [], '99').code, 'REPLAY_STOP_UNKNOWN');
  assert.equal(clear(cellStop, evidenceRefs, w.venueRevision(), w.venueId).code, 'REPLAY_STOP_UNKNOWN');
  assert.equal(clear(venueStop, evidenceRefs, w.revision()).code, 'REPLAY_STOP_UNKNOWN');
  assert.equal(clear(cellStop, [], '99').code, 'REPLAY_MISSING_EVIDENCE');
  assert.equal(clear(cellStop, evidenceRefs, '99').code, 'REPLAY_REVISION_CONFLICT');
  // The venue keeps its own revision, which only its stops change.
  assert.notEqual(w.venueRevision(), w.revision());
  assert.equal(clear(venueStop, evidenceRefs, w.revision(), w.venueId).code, 'REPLAY_REVISION_CONFLICT');
  assert.ok(clear(venueStop, evidenceRefs, w.venueRevision(), w.venueId).saved);
  assert.ok(clear(cellStop, evidenceRefs, w.revision()).saved);
  assert.equal(clear(cellStop, evidenceRefs, w.revision()).code, 'REPLAY_STOP_UNKNOWN');
});

test('a cell command checks a cancelled epoch, then the control revision, before its own checks', (t) => {
  const w = replay(t);
  w.create();
  w.stop();
  assert.equal(w.refusal(w.request('NextFrame', w.next(1), '1')), 'REPLAY_REVISION_CONFLICT');
  assert.equal(w.refusal(w.request('NextFrame', w.next(1), w.revision())), 'REPLAY_PAUSED');
  assert.equal(w.refusal(w.command('EndStep', { ...w.end, runId: randomUUID() }, '1')), 'REPLAY_REVISION_CONFLICT');

  const external = replay(t, { sheet: true });
  external.create();
  const cancellation = {
    runId: external.paper.runId,
    cellId: external.cellId,
    lifecycleEpoch: '1',
    controlRevision: '1',
    planId: external.paper.planId,
    ruleManifestId: randomUUID(),
    state: 'CANCELLED',
    currentStepId: external.steps.first,
    blockingConditionIds: [],
  };
  const report = { planId: external.paper.planId, cancellation, decisionId: randomUUID() };
  const change = external.request('FileScoreChange', { report, signature: external.signed(report) }, '1');
  assert.equal(external.send(change).saved.cancellation.state, 'CANCELLED');
  // A command still at the cancelled epoch is told so even when its revision is also stale.
  assert.equal(external.refusal(external.command('EndStep', external.end, '1')), 'REPLAY_STALE_EPOCH');
  assert.equal(external.refusal(external.command('PrepareStep', external.open, '1')), 'REPLAY_STALE_EPOCH');
  const current = { ...external.end, lifecycleEpoch: '1' };
  assert.equal(external.refusal(external.command('EndStep', current, '1')), 'REPLAY_REVISION_CONFLICT');
});

test('a next-day review needs a windowed sheet, and resuming such a sheet needs the filed day', (t) => {
  const w = replay(t);
  w.create();
  const day = { decisionId: randomUUID(), oldRunId: w.paper.runId };
  const resumption = {
    oldRunId: w.paper.runId,
    newRunId: randomUUID(),
    decisionId: day.decisionId,
    newRuleManifestId: randomUUID(),
    newCollectionPlanId: randomUUID(),
  };
  assert.equal(w.refusal(w.request('ContinueScoreReview', day, '2')), 'REPLAY_REVISION_CONFLICT');
  assert.equal(w.refusal(w.request('ContinueScoreReview', day, '1')), 'REPLAY_DAY_REQUIRED');
  assert.equal(w.refusal(w.command('CreateResumptionRun', resumption, '1')), 'REPLAY_DAY_REQUIRED');

  const unwindowed = replay(t, { sheet: true });
  unwindowed.create();
  assert.equal(unwindowed.refusal(unwindowed.request('ContinueScoreReview', day, '1')), 'REPLAY_DAY_REQUIRED');
  const token = { ...unwindowed.open, readinessToken: 'score-replay:x' };
  assert.equal(
    unwindowed.refusal(unwindowed.command('ResumeStep', token, '1'), {}),
    'REPLAY_EXTERNAL_SCORE_FILE_REQUIRED',
  );

  const windowed = replay(t, { sheet: true, window: true });
  windowed.create();
  const resume = windowed.command('ResumeStep', { ...windowed.open, readinessToken: 'score-replay:x' }, '1');
  // The missing day is reported before the missing review session.
  assert.equal(windowed.refusal(resume, {}), 'REPLAY_DAY_REQUIRED');
  assert.equal(
    windowed.refusal({ ...resume, commandId: randomUUID(), expectedControlRevision: '2' }, {}),
    'REPLAY_REVISION_CONFLICT',
  );
  const daily = { ...day, oldRunId: windowed.paper.runId };
  assert.equal(windowed.refusal(windowed.request('ContinueScoreReview', daily, '1')), 'REPLAY_SCORE_SHEET_MISSING');
  windowed.writeSheet();
  assert.equal(windowed.refusal(windowed.request('ContinueScoreReview', daily, '1')), 'REPLAY_DAY_MISMATCH');
});

test('a signed failed window check leaves a paused replay available for a corrected day review', (t) => {
  const w = replay(t, { sheet: true, window: true });
  w.create();
  w.writeSheet();
  const { readinessToken } = w.send(w.command('PrepareStep', w.open, w.revision())).saved;
  assert.ok(w.send(w.command('AuthorizeStep', { ...w.open, readinessToken }, w.revision())).saved);
  const stopId = randomUUID();
  assert.ok(w.stop(stopId).saved);
  const evidenceRefs = [{ kind: 'DOCUMENT', digest: digest(['postponement']) }];
  assert.ok(w.send(w.command('ClearStop', { stopId, reason: 'Postponed', evidenceRefs }, w.revision())).saved);
  const revision = w.revision();
  const day = { decisionId: w.paper.window.decisionId, oldRunId: w.paper.runId };
  const review = dayReview(w.paper);
  w.writeDay({ ...review, grant: { ...review.grant, coversWindow: false, issues: ['GRANT_ENDS_EARLY'] } });
  assert.equal(w.refusal(w.request('ContinueScoreReview', day, revision)), 'REPLAY_DAY_MISMATCH');
  assert.equal(w.revision(), revision);
  w.writeDay({ ...review, grant: { ...review.grant, coversWindow: true, issues: [] } });
  assert.equal(w.send(w.request('ContinueScoreReview', day, revision)).saved.mode, 'CONTINUE');
});

test('opening a score sheet needs an external sheet and a review session', (t) => {
  const w = replay(t);
  w.create();
  const token = { ...w.open, readinessToken: 'score-replay:x' };
  assert.equal(w.refusal(w.command('PrepareStep', w.open, '1')), 'REPLAY_EXTERNAL_SCORE_FILE_REQUIRED');
  assert.equal(w.refusal(w.command('AuthorizeStep', token, '1')), 'REPLAY_EXTERNAL_SCORE_FILE_REQUIRED');
  assert.equal(w.refusal(w.command('ResumeStep', token, '1')), 'REPLAY_EXTERNAL_SCORE_FILE_REQUIRED');

  const external = replay(t, { sheet: true });
  external.create();
  const prepare = (payload) => external.command('PrepareStep', payload, '1');
  assert.equal(
    external.refusal(prepare(external.open), { bootId: randomUUID() }),
    'REPLAY_EXTERNAL_SCORE_FILE_REQUIRED',
  );
  assert.equal(external.refusal(prepare({ ...external.open, planDigest: digest([]) })), 'REPLAY_PLAN_CONFLICT');
});

test('a filed report skips the stop and case checks, except a score change on a paper without a sheet', (t) => {
  const w = replay(t);
  w.create();
  const change = (payload) => w.refusal(w.request('FileScoreChange', payload, w.revision()));
  // Without an external sheet a score change ends in the checks for advancing a step.
  assert.equal(change({ report: {}, signature: '' }), 'REPLAY_RUN_CONFLICT');
  assert.equal(change({ ...w.run }), 'REPLAY_PLAN_CONFLICT');
  assert.equal(change({ ...w.advance }), 'REPLAY_PLAN_CONFLICT');
  w.stop();
  assert.equal(change({ ...w.advance }), 'REPLAY_PAUSED');
  assert.equal(w.refusal(w.request('FileCaseReview', { report: {}, signature: '' }, '1')), 'REPLAY_REVISION_CONFLICT');
  assert.equal(
    w.refusal(w.request('FileCaseReview', { report: {}, signature: '' }, w.revision())),
    'REPLAY_CASE_MISMATCH',
  );

  const pending = replay(t, { cases: true });
  pending.create();
  assert.equal(pending.refusal(pending.request('FileScoreChange', { ...pending.advance }, '1')), 'REPLAY_OPEN_CASES');

  const external = replay(t, { sheet: true });
  external.create();
  external.stop();
  const filed = { report: { planId: external.paper.planId }, signature: '' };
  assert.equal(external.refusal(external.request('FileScoreChange', filed, '2')), 'REPLAY_CHANGE_MISMATCH');
  assert.equal(external.refusal(external.request('FileCaseReview', filed, '2')), 'REPLAY_CASE_MISMATCH');
});

test('reading the next frame checks the sheet, the stops, the cases, the frame, then the step end', (t) => {
  const external = replay(t, { sheet: true });
  external.create();
  external.stop();
  assert.equal(external.refusal(external.request('NextFrame', external.next(0), '2')), 'REPLAY_REVIEW_CLOSED');

  const opened = replay(t, { sheet: true });
  opened.create();
  opened.writeSheet();
  const { readinessToken } = opened.send(opened.command('PrepareStep', opened.open, '1')).saved;
  assert.ok(opened.send(opened.command('AuthorizeStep', { ...opened.open, readinessToken }, '1')).saved);
  opened.removeSheet();
  const wrong = { frameDigest: digest(['other']) };
  assert.equal(opened.refusal(opened.request('NextFrame', wrong, opened.revision())), 'REPLAY_SCORE_SHEET_MISSING');
  opened.writeSheet();
  assert.equal(opened.refusal(opened.request('NextFrame', wrong, opened.revision())), 'REPLAY_WRONG_FRAME');

  const pending = replay(t, { cases: true });
  pending.create();
  const stopId = randomUUID();
  pending.stop(stopId, pending.venueId);
  assert.equal(pending.refusal(pending.request('NextFrame', wrong, pending.revision())), 'REPLAY_PAUSED');
  const evidenceRefs = [{ kind: 'DOCUMENT', digest: digest(['stop order']) }];
  const clear = { stopId, reason: 'Checked', evidenceRefs };
  assert.ok(
    pending.send(pending.command('ClearStop', clear, pending.venueRevision(), { targetId: pending.venueId })).saved,
  );
  assert.equal(pending.refusal(pending.request('NextFrame', wrong, pending.revision())), 'REPLAY_OPEN_CASES');

  const w = replay(t);
  w.create();
  assert.equal(w.refusal(w.request('NextFrame', wrong, '1')), 'REPLAY_WRONG_FRAME');
  assert.equal(w.send(w.request('NextFrame', w.next(0), '1')).saved.frameDigest, w.paper.frames[1]);
  assert.equal(w.refusal(w.request('NextFrame', wrong, '2')), 'REPLAY_WRONG_FRAME');
  assert.equal(w.refusal(w.request('NextFrame', w.next(1), '2')), 'REPLAY_END');
});

test('ending and advancing a step check the run, then the step, the plan and the frames read', (t) => {
  const w = replay(t);
  w.create();
  const end = (payload) => w.refusal(w.command('EndStep', payload, w.revision()));
  const advance = (payload) => w.refusal(w.command('AdvanceStep', payload, w.revision()));
  assert.equal(end({ ...w.end, runId: randomUUID(), stepId: randomUUID() }), 'REPLAY_RUN_CONFLICT');
  assert.equal(end({ ...w.end, lifecycleEpoch: '1' }), 'REPLAY_RUN_CONFLICT');
  assert.equal(end({ ...w.end, stepId: randomUUID() }), 'REPLAY_STEP_CONFLICT');
  assert.equal(end(w.end), 'REPLAY_UNREAD_SCORES');
  assert.equal(advance({ ...w.advance, runId: randomUUID(), planDigest: digest([]) }), 'REPLAY_RUN_CONFLICT');
  assert.equal(advance({ ...w.advance, planDigest: digest([]), toStepId: randomUUID() }), 'REPLAY_PLAN_CONFLICT');
  assert.equal(advance({ ...w.advance, toStepId: randomUUID() }), 'REPLAY_STEP_NOT_CLOSED');
  assert.ok(w.send(w.request('NextFrame', w.next(0), w.revision())).saved);
  assert.ok(w.send(w.command('EndStep', w.end, w.revision())).saved);
  assert.equal(end(w.end), 'REPLAY_STEP_CONFLICT');
  assert.equal(w.refusal(w.request('NextFrame', w.next(1), w.revision())), 'REPLAY_END');
  assert.equal(advance({ ...w.advance, toStepId: randomUUID() }), 'REPLAY_STEP_CONFLICT');
  assert.equal(w.send(w.command('AdvanceStep', w.advance, w.revision())).saved.step.stepId, w.steps.second);
  assert.ok(w.send(w.command('EndStep', { ...w.end, stepId: w.steps.second }, w.revision())).saved);
  const last = { ...w.advance, fromStepId: w.steps.second, toStepId: w.steps.first };
  assert.equal(advance(last), 'REPLAY_STEP_CONFLICT');
});

test('a request in the replay format without a payload object is refused unread', (t) => {
  const w = replay(t);
  for (const operation of ['NextFrame', 'FileCaseReview', 'FileScoreChange', 'ContinueScoreReview'])
    for (const payload of [undefined, null, 'frame', []]) {
      const { payload: _sent, ...request } = w.request(operation, w.next(0), '1');
      assert.throws(() => w.send(payload === undefined ? request : { ...request, payload }), {
        code: 'REPLAY_COMMAND_REQUIRED',
      });
    }
});
