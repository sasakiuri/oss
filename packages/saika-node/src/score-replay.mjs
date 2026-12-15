// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';

import { canonicalWireValue as canonical, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { runCli } from './app/cli.mjs';
import { localLedgerPath } from './ledger/ledger-location.mjs';
import { decodeSignature, verifySignature } from './records/evidence/signed-statement.mjs';
import { waitingFor, fileCaseReview, reviewRequirements } from './records/replay/score-replay-cases.mjs';
import { reviewDay } from './records/replay/score-replay-day.mjs';
import {
  validateExternalSheet,
  changes,
  fileChange,
  filedSheet,
  sheetStatus,
  openScoreSheet,
} from './records/replay/score-replay-sheets.mjs';
import { verificationKey } from './venue-sync/venue-authority-fence.mjs';
import { ApiError, problem, readCommand, validateRecord } from './wire.mjs';

// A replay is a private copy of a finite, pre-recorded score archive. Its only
// output is a review of those frames. It has no connection to a venue service.
const format = 'saika.score-replay.v1';
function check(value, code) {
  if (!value) throw new ApiError(409, code);
}
const id = (value) => validateRecord('Id', value);
function review(frame, entries) {
  const seen = new Set();
  const rows = [];
  for (const participant of frame.participants) {
    for (const shot of participant.shots) {
      const observationId = id(shot.id);
      check(!seen.has(observationId), 'REPLAY_DUPLICATE_OBSERVATION');
      seen.add(observationId);
      const entry = entries.get(observationId);
      const allowedMode = entry?.participantId === participant.id ? entry.allowedMode : null;
      const observedMode = shot.mode;
      const consistent = allowedMode && observedMode === allowedMode && shot.recorded === (allowedMode === 'match');
      rows.push({
        participantId: id(participant.id),
        observationId,
        allowedMode,
        observedMode,
        displayMode: participant.mode,
        disposition: !consistent ? 'REVIEW' : shot.recorded ? 'COUNTED' : 'EXCLUDED',
        score: shot.score,
      });
    }
  }
  return rows;
}
function indexPaper(paper) {
  const entries = new Map();
  for (const entry of paper.entries) {
    id(entry.participantId);
    check(
      !entries.has(id(entry.observationId)) && ['match', 'sighting'].includes(entry.allowedMode),
      'REPLAY_INVALID_ENTRY',
    );
    entries.set(entry.observationId, entry);
  }
  return entries;
}

export function createReplay(db, archive) {
  check(archive.format === format, 'REPLAY_ARCHIVE_REQUIRED');
  const key = verificationKey(archive.reviewerKey);
  const stepIds = new Set(),
    runIds = new Set(),
    planIds = new Set(),
    cells = new Set();
  check(Array.isArray(archive.plans) && archive.plans.length, 'REPLAY_PLAN_REQUIRED');
  for (const { paper, signature, frames } of archive.plans) {
    check(
      verifySignature(canonical(paper), key, decodeSignature(signature, 'base64', 'lenient')),
      'REPLAY_SIGNATURE_REQUIRED',
    );
    check(
      !cells.has(id(paper.cellId)) && !planIds.has(id(paper.planId)) && paper.cellId !== archive.venueId,
      'REPLAY_PLAN_CONFLICT',
    );
    cells.add(paper.cellId);
    planIds.add(paper.planId);
    id(paper.policyId);
    check(
      paper.workspaceId === archive.workspaceId && paper.venueId === archive.venueId && !runIds.has(id(paper.runId)),
      'REPLAY_PLAN_CONFLICT',
    );
    runIds.add(paper.runId);
    validateRecord('Counter', paper.lifecycleEpoch);
    check(paper.steps?.[0]?.first === 0, 'REPLAY_STEP_ORDER');
    const prior = new Set();
    for (const [i, step] of paper.steps.entries()) {
      check(
        !stepIds.has(id(step.stepId)) &&
          Number.isSafeInteger(step.first) &&
          step.first < frames.length &&
          (i === 0 || paper.steps[i - 1].first < step.first),
        'REPLAY_STEP_ORDER',
      );
      if (step.recoveryOf) {
        check(prior.has(step.recoveryOf), 'REPLAY_RECOVERY_SOURCE');
        validateRecord('Reason', step.reason);
      }
      prior.add(step.stepId);
      stepIds.add(step.stepId);
    }
    if (paper.sheet) validateExternalSheet(paper, frames[0]);
    const entries = paper.sheet ? new Map() : indexPaper(paper);
    check(frames.length > 0 && frames.length === paper.frames.length, 'REPLAY_FRAME_COUNT');
    reviewRequirements(paper, frames);
    const first = frames[0];
    let revision = -1;
    for (const [n, frame] of frames.entries()) {
      check(digest(frame) === paper.frames[n], 'REPLAY_FRAME_CHANGED');
      check(
        id(frame.sourceId) === first.sourceId &&
          frame.subjectId === first.subjectId &&
          frame.generation === first.generation &&
          Number.isSafeInteger(frame.revision) &&
          frame.revision > revision,
        'REPLAY_FRAME_ORDER',
      );
      revision = frame.revision;
      review(frame, entries);
    }
  }
  id(archive.workspaceId);
  id(archive.venueId);
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE replay_archive (singleton INTEGER PRIMARY KEY CHECK(singleton=1), file TEXT NOT NULL, digest TEXT NOT NULL) STRICT;
    CREATE TABLE replay_cells (id TEXT PRIMARY KEY, status TEXT NOT NULL, position INTEGER NOT NULL, revision INTEGER NOT NULL) STRICT;
    CREATE TABLE replay_case_reviews (id TEXT PRIMARY KEY, report TEXT NOT NULL) STRICT;
    CREATE TABLE replay_previews (token TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT;
    CREATE TABLE replay_sheets (cell TEXT PRIMARY KEY, original TEXT NOT NULL, opened_by TEXT NOT NULL) STRICT;
    CREATE TABLE replay_changes (cell TEXT NOT NULL, record TEXT NOT NULL) STRICT;
    CREATE TABLE replay_calendar (cell TEXT PRIMARY KEY, run TEXT UNIQUE, original TEXT NOT NULL, result TEXT NOT NULL) STRICT;
    CREATE TABLE replay_closed (step TEXT PRIMARY KEY, cell TEXT NOT NULL, record TEXT NOT NULL) STRICT;
    CREATE TABLE replay_stops (id TEXT PRIMARY KEY, scope TEXT NOT NULL, record TEXT NOT NULL, resolution TEXT) STRICT;
    CREATE TABLE replay_requests (id TEXT PRIMARY KEY, request TEXT NOT NULL, result TEXT NOT NULL) STRICT;`);
  db.prepare('INSERT INTO replay_archive VALUES(1,?,?)').run(JSON.stringify(archive), digest(archive));
  db.exec('COMMIT');
}
function load(db) {
  const row = db.prepare('SELECT file,digest FROM replay_archive').get();
  const archive = JSON.parse(row.file);
  check(archive.format === format && digest(archive) === row.digest, 'REPLAY_ARCHIVE_CHANGED');
  return archive;
}
function activeStops(db, archive, cellId) {
  return db
    .prepare('SELECT record FROM replay_stops WHERE scope IN (?,?) AND resolution IS NULL ORDER BY rowid')
    .all(archive.venueId, cellId)
    .map((r) => JSON.parse(r.record));
}
function venueRevision(db, archive) {
  return String(
    db.prepare('SELECT COUNT(*)+COUNT(resolution) AS n FROM replay_stops WHERE scope=?').get(archive.venueId).n,
  );
}
function stepAt(paper, cell) {
  return paper.steps.findLast((step) => step.first <= cell.position);
}
function cellView(db, archive, cell, session) {
  const { paper, frames } = archive.plans.find((p) => p.paper.cellId === cell.id);
  const frame = frames[cell.position];
  const entries = paper.sheet ? filedSheet(db, paper) : paper;
  const waiting = waitingFor(db, paper),
    stops = activeStops(db, archive, cell.id);
  const status = paper.sheet && sheetStatus(db, paper, session, stops, waiting);
  return {
    cellId: cell.id,
    planId: paper.planId,
    ...(paper.window && {
      dayReview: JSON.parse(
        db.prepare('SELECT result FROM replay_calendar WHERE cell=?').get(cell.id)?.result ?? 'null',
      ),
    }),
    policyId: paper.policyId,
    planDigest: digest(paper),
    runId: paper.runId,
    lifecycleEpoch: status?.change?.cancellation?.lifecycleEpoch ?? paper.lifecycleEpoch,
    stepId: stepAt(paper, cell).stepId,
    step: stepAt(paper, cell),
    closed: db
      .prepare('SELECT record FROM replay_closed WHERE cell=? ORDER BY rowid')
      .all(cell.id)
      .map((row) => JSON.parse(row.record)),
    subjectId: frame.subjectId,
    revision: String(cell.revision),
    position: cell.position,
    state: cell.status,
    frameDigest: paper.frames[cell.position],
    phase: frame.phase,
    waitingFor: waiting,
    stops,
    ...(status && {
      scoreSource: paper.sheet.sourceId,
      sourcePresent: !!status.sheet,
      issues: status.issues,
      change: status.change,
    }),
    review: entries ? review(frame, indexPaper(entries)) : [],
  };
}
export function readReplay(db, session) {
  const archive = load(db);
  return {
    format,
    workspaceId: archive.workspaceId,
    venueId: archive.venueId,
    venueRevision: venueRevision(db, archive),
    cells: db
      .prepare('SELECT * FROM replay_cells ORDER BY rowid')
      .all()
      .map((c) => cellView(db, archive, c, session)),
    cleared: db
      .prepare('SELECT record,resolution FROM replay_stops WHERE resolution IS NOT NULL ORDER BY rowid')
      .all()
      .map((r) => ({ stop: JSON.parse(r.record), resolution: JSON.parse(r.resolution) })),
  };
}
function createCell({ db, archive, command: { targetId, payload }, plan, cell }) {
  check(
    !cell && plan && payload.policyId === plan.paper.policyId && payload.planId === plan.paper.planId,
    'REPLAY_PLAN_CONFLICT',
  );
  const status = plan.paper.sheet ? 'PLANNED' : activeStops(db, archive, targetId).length ? 'PAUSED' : 'ACTIVE';
  db.prepare('INSERT INTO replay_cells VALUES(?,?,0,1)').run(targetId, status);
  return { cellId: targetId, planId: payload.planId, status };
}
function requestStop({ db, command: { targetId, payload }, venue, stop }) {
  check(payload.scope.id === targetId && payload.scope.kind === (venue ? 'VENUE' : 'CELL'), 'REPLAY_STOP_SCOPE');
  check(!stop?.resolution, 'REPLAY_STOP_CLEARED');
  check(!stop, 'REPLAY_STOP_EXISTS');
  db.prepare('INSERT INTO replay_stops VALUES(?,?,?,NULL)').run(payload.stopId, targetId, JSON.stringify(payload));
  db.prepare(
    "UPDATE replay_cells SET status=CASE WHEN status IN ('PLANNED','CANCELLED','ENDED','POSTPONED') THEN status ELSE 'PAUSED' END,revision=revision+1 WHERE id=? OR ?",
  ).run(targetId, Number(venue));
  return payload;
}
// A stop is cleared at the revision of its own target, so a venue stop does not wait for any one cell.
function clearStop({ db, archive, command: { targetId, payload, expectedControlRevision }, venue, cell, stop }) {
  check(stop && stop.scope === targetId && !stop.resolution, 'REPLAY_STOP_UNKNOWN');
  check(payload.evidenceRefs.length, 'REPLAY_MISSING_EVIDENCE');
  const revision = venue ? venueRevision(db, archive) : cell.revision;
  check(String(revision) === expectedControlRevision, 'REPLAY_REVISION_CONFLICT');
  db.prepare('UPDATE replay_stops SET resolution=? WHERE id=?').run(JSON.stringify(payload), payload.stopId);
  db.prepare('UPDATE replay_cells SET revision=revision+1 WHERE id=? OR ?').run(targetId, Number(venue));
  return payload;
}
function recordDayReview({ db, archive, command, session, plan: { paper }, cell }) {
  check(paper.sheet && paper.window, 'REPLAY_DAY_REQUIRED');
  const status = sheetStatus(db, paper, session, activeStops(db, archive, cell.id), waitingFor(db, paper));
  if (status.issues.length) throw new ApiError(409, status.issues[0]);
  return reviewDay(db, archive, paper, cell, command, session);
}
function openSheet({ db, archive, command, session, plan: { paper }, cell }) {
  check(paper.sheet && session?.dir && session.bootId, 'REPLAY_EXTERNAL_SCORE_FILE_REQUIRED');
  return openScoreSheet(
    db,
    paper,
    cell,
    stepAt(paper, cell),
    command,
    session,
    sheetStatus(db, paper, session, activeStops(db, archive, cell.id), waitingFor(db, paper)),
    indexPaper,
  );
}
// A sheet with a next-day window reopens only after that day's review is filed, which is reported before
// anything about the review session or the sheet itself.
function resumeSheet(context) {
  const { db, plan, cell } = context;
  if (plan.paper.window && !db.prepare('SELECT 1 FROM replay_calendar WHERE cell=?').get(cell.id))
    throw new ApiError(409, 'REPLAY_DAY_REQUIRED');
  return openSheet(context);
}
// A case review is what an open case waits for, so filing one does not wait for the frame checks.
function fileCase({ db, archive, command: { targetId, payload }, plan: { paper } }) {
  const result = fileCaseReview(db, paper, archive.reviewerKey, payload);
  db.prepare('UPDATE replay_cells SET revision=revision+1 WHERE id=?').run(targetId);
  return result;
}
// A score change amends an external score sheet and, like a case review, does not wait for the frame checks.
// A paper without a sheet has nothing to amend: the request goes on to the frame checks and is refused there.
function fileScoreChange(context) {
  const { db, archive, command, plan } = context;
  return plan.paper.sheet ? fileChange(db, archive, plan.paper, command) : progress(context);
}
// Reading the next frame, ending a step and advancing to the next step move through the signed frames, so
// they wait for an open score sheet, the stops and the open cases.
function progress({ db, archive, command, session, plan, cell }) {
  const { operation, targetId, payload } = command;
  const { paper } = plan;
  if (paper.sheet) {
    check(cell.status === 'ACTIVE' || cell.status === 'ENDED', 'REPLAY_REVIEW_CLOSED');
    const status = sheetStatus(db, paper, session, [], []);
    if (status.issues.length) throw new ApiError(409, status.issues[0]);
  }
  check(!activeStops(db, archive, targetId).length, 'REPLAY_PAUSED');
  check(!waitingFor(db, paper).length, 'REPLAY_OPEN_CASES');
  const step = stepAt(paper, cell);
  const following = paper.steps[paper.steps.indexOf(step) + 1];
  const boundary = following?.first ?? plan.frames.length;
  if (operation === 'NextFrame') {
    check(payload.frameDigest === paper.frames[cell.position], 'REPLAY_WRONG_FRAME');
    check(cell.position + 1 < boundary && cell.status !== 'ENDED', 'REPLAY_END');
  } else {
    check(payload.runId === paper.runId && payload.lifecycleEpoch === paper.lifecycleEpoch, 'REPLAY_RUN_CONFLICT');
    if (operation === 'EndStep') {
      check(step.stepId === payload.stepId && cell.status !== 'ENDED', 'REPLAY_STEP_CONFLICT');
      check(cell.position + 1 === boundary, 'REPLAY_UNREAD_SCORES');
      const record = { ...payload, frameDigest: paper.frames[cell.position], commandId: command.commandId };
      db.prepare('INSERT INTO replay_closed VALUES(?,?,?)').run(step.stepId, targetId, JSON.stringify(record));
      db.prepare("UPDATE replay_cells SET status='ENDED',revision=revision+1 WHERE id=?").run(targetId);
      return record;
    }
    check(operation === 'AdvanceStep' && payload.planDigest === digest(paper), 'REPLAY_PLAN_CONFLICT');
    check(cell.status === 'ENDED', 'REPLAY_STEP_NOT_CLOSED');
    check(payload.fromStepId === step.stepId && payload.toStepId === following?.stepId, 'REPLAY_STEP_CONFLICT');
    if (following.recoveryOf)
      check(
        db.prepare('SELECT 1 FROM replay_closed WHERE step=? AND cell=?').get(following.recoveryOf, targetId),
        'REPLAY_RECOVERY_SOURCE',
      );
  }
  db.prepare("UPDATE replay_cells SET position=position+1,revision=revision+1,status='ACTIVE' WHERE id=?").run(
    targetId,
  );
  return {
    cellId: targetId,
    frameDigest: plan.paper.frames[cell.position + 1],
    step: operation === 'AdvanceStep' ? following : step,
  };
}

// The operations a replay runs. `format` is how a request arrives: in this tool's own format (`replay`),
// read field by field in readReplayRequest, or as a v3 command validated by the wire contract (`wire`).
// `target` is what the request names, and decides the checks apply makes before `run`: `plan` is a cell not
// created yet; `cell or venue` needs a created cell or the venue; `cell` needs a created cell, its current
// lifecycle epoch once a score change cancelled it, and its control revision.
const replayOperations = {
  CreateCell: { format: 'wire', target: 'plan', run: createCell },
  RequestStop: { format: 'wire', target: 'cell or venue', run: requestStop },
  ClearStop: { format: 'wire', target: 'cell or venue', run: clearStop },
  NextFrame: { format: 'replay', target: 'cell', run: progress },
  EndStep: { format: 'wire', target: 'cell', run: progress },
  AdvanceStep: { format: 'wire', target: 'cell', run: progress },
  PrepareStep: { format: 'wire', target: 'cell', run: openSheet },
  AuthorizeStep: { format: 'wire', target: 'cell', run: openSheet },
  ResumeStep: { format: 'wire', target: 'cell', run: resumeSheet },
  ContinueScoreReview: { format: 'replay', target: 'cell', run: recordDayReview },
  CreateResumptionRun: { format: 'wire', target: 'cell', run: recordDayReview },
  FileCaseReview: { format: 'replay', target: 'cell', run: fileCase },
  FileScoreChange: { format: 'replay', target: 'cell', run: fileScoreChange },
};
const arrivingAs = (kind) => Object.keys(replayOperations).filter((name) => replayOperations[name].format === kind);
const replayFormat = arrivingAs('replay'),
  wireFormat = arrivingAs('wire');

function apply(db, archive, command, session) {
  const { operation, targetId, payload, expectedControlRevision } = command;
  check(Date.parse(command.expiresAt) > Date.now(), 'COMMAND_EXPIRED');
  const { target, run } = replayOperations[operation];
  const venue = targetId === archive.venueId;
  const plan = archive.plans.find((p) => p.paper.cellId === targetId);
  const cell = db.prepare('SELECT * FROM replay_cells WHERE id=?').get(targetId);
  const context = { db, archive, command, session, venue, plan, cell };
  if (target === 'plan') return run(context);
  check(cell || venue, 'REPLAY_UNKNOWN_CELL');
  const stop = db.prepare('SELECT * FROM replay_stops WHERE id=?').get(payload.stopId ?? null);
  if (target === 'cell or venue') return run({ ...context, stop });
  check(cell, 'REPLAY_UNKNOWN_CELL');
  const { paper } = plan;
  if (paper.sheet && changes(db, paper)?.cancellation && payload.lifecycleEpoch === paper.lifecycleEpoch)
    throw new ApiError(409, 'REPLAY_STALE_EPOCH');
  check(expectedControlRevision === String(cell.revision), 'REPLAY_REVISION_CONFLICT');
  return run(context);
}
function readReplayRequest(bytes) {
  const cmd = parseWireJson(bytes);
  if (!replayFormat.includes(cmd.operation)) {
    const request = readCommand(bytes);
    check(wireFormat.includes(request.operation), 'REPLAY_COMMAND_REQUIRED');
    return request;
  }
  check(
    cmd.format === format &&
      cmd.schemaVersion === '3.0' &&
      typeof cmd.payload === 'object' &&
      cmd.payload !== null &&
      !Array.isArray(cmd.payload),
    'REPLAY_COMMAND_REQUIRED',
  );
  id(cmd.commandId);
  id(cmd.targetId);
  validateRecord('Timestamp', cmd.expiresAt);
  validateRecord('Counter', cmd.expectedControlRevision);
  if (cmd.operation === 'NextFrame') validateRecord('Digest', cmd.payload.frameDigest);
  return cmd;
}
export function replayRequest(db, bytes, session) {
  const command = readReplayRequest(bytes);
  db.exec('BEGIN IMMEDIATE');
  try {
    const archive = load(db);
    check(command.workspaceId === archive.workspaceId, 'REPLAY_WORKSPACE_MISMATCH');
    const old = db.prepare('SELECT request,result FROM replay_requests WHERE id=?').get(command.commandId);
    if (old) {
      check(digest(command) === digest(JSON.parse(old.request)), 'COMMAND_ID_CONFLICT');
      db.exec('COMMIT');
      return { ...JSON.parse(old.result), replayed: true };
    }
    const result = { format, commandId: command.commandId };
    db.exec('SAVEPOINT change');
    try {
      result.saved = apply(db, archive, command, session);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      db.exec('ROLLBACK TO change');
      result.code = error.code;
    }
    db.exec('RELEASE change');
    db.prepare('INSERT INTO replay_requests VALUES(?,?,?)').run(
      command.commandId,
      JSON.stringify(command),
      JSON.stringify(result),
    );
    db.exec('COMMIT');
    return result;
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}
runCli(import.meta.url, async () => {
  const [action, dir, file] = process.argv.slice(2);
  if (!['import', 'submit', 'view', 'serve'].includes(action) || !dir)
    throw new Error('Use import DIRECTORY ARCHIVE, submit DIRECTORY FILE, view DIRECTORY or serve DIRECTORY.');
  if (action === 'import') mkdirSync(dir, { mode: 0o700 });
  const session = { dir, bootId: randomUUID() };
  const path = localLedgerPath(join(dir, 'score-replay.sqlite'));
  if (action === 'import') writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(path, { readOnly: action === 'view' });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL');
    if (action === 'import') createReplay(db, parseWireJson(readFileSync(file)));
    if (action === 'serve') {
      console.log(JSON.stringify({ format, bootId: session.bootId }));
      for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
        const input = Buffer.from(line);
        try {
          console.log(JSON.stringify(replayRequest(db, input, session)));
        } catch (error) {
          const { body } = problem(error);
          console.log(
            JSON.stringify({
              format,
              code: body.code,
              ...(body.code === 'STORAGE_FAULT' && {
                commandId: readReplayRequest(input).commandId,
                unconfirmedBytes: input.length,
              }),
            }),
          );
        }
      }
    } else if (action === 'submit') console.log(JSON.stringify(replayRequest(db, readFileSync(file ?? 0), session)));
    else {
      db.exec('BEGIN');
      console.log(JSON.stringify(readReplay(db, session)));
      db.exec('COMMIT');
    }
  } finally {
    db.close();
  }
});
