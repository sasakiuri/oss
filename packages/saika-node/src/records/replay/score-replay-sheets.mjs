// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { canonicalWireValue as canonical, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { verificationKey } from '../../venue-sync/venue-authority-fence.mjs';
import { ApiError, requireValue as check, validateRecord } from '../../wire.mjs';
import { utcClockTick } from '../cases/utc-instant.mjs';
import { decodeSignature, verifySignature } from '../evidence/signed-statement.mjs';

/** The entries of a plan paper or score sheet by observation ID. */
export function indexPaper(paper) {
  const entries = new Map();
  for (const entry of paper.entries) {
    validateRecord('Id', entry.participantId);
    check(
      !entries.has(validateRecord('Id', entry.observationId)) && ['match', 'sighting'].includes(entry.allowedMode),
      'REPLAY_INVALID_ENTRY',
    );
    entries.set(entry.observationId, entry);
  }
  return entries;
}

export function validateExternalSheet(paper, first) {
  const { sheet } = paper;
  check(!paper.entries && validateRecord('Id', sheet.sourceId) === first.sourceId, 'REPLAY_SHEET_CONFLICT');
  validateRecord('Id', sheet.meetId);
  validateRecord('Digest', sheet.digest);
  if (paper.selection) {
    validateRecord('Id', paper.selection.scopeId);
    validateRecord('Id', paper.selection.publicationId);
    validateRecord('Counter', paper.selection.edition);
    validateRecord('Digest', paper.selection.sourceCutDigest);
    validateRecord('Digest', paper.selection.filedListDigest);
    const members = paper.selection.filedResultRevisions;
    check(
      Array.isArray(members) &&
        members.length > 0 &&
        new Set(members.map((r) => validateRecord('Id', r.entryId))).size === members.length &&
        members.every((r) => validateRecord('Id', r.resultRevisionId)),
      'REPLAY_SELECTION_CONFLICT',
    );
  }
}
function readSheet(dir, paper) {
  const name = join(dir, paper.sheet.sourceId + '.json');
  try {
    const file = lstatSync(name);
    if (!file.isFile() || file.size > 262144) return null;
    /** @type {any} The sheet is checked against the plan below. */
    const sheet = parseWireJson(readFileSync(name));
    if (
      sheet.planId !== paper.planId ||
      sheet.sourceId !== paper.sheet.sourceId ||
      digest(sheet) !== paper.sheet.digest ||
      !Array.isArray(sheet.entries)
    )
      return null;
    return sheet;
  } catch {
    return null;
  }
}
export function filedSheet(db, paper) {
  const row = db.prepare('SELECT original FROM replay_sheets WHERE cell=?').get(paper.cellId);
  return row && JSON.parse(row.original);
}
export function changes(db, paper) {
  const row = db
    .prepare('SELECT record FROM replay_changes WHERE cell=? ORDER BY rowid DESC LIMIT 1')
    .get(paper.cellId);
  return row ? JSON.parse(row.record) : null;
}
export function fileChange(db, archive, paper, command) {
  const { report, signature } = command.payload;
  check(
    report &&
      report.planId === paper.planId &&
      typeof signature === 'string' &&
      verifySignature(
        canonical(report),
        verificationKey(archive.reviewerKey),
        decodeSignature(signature, 'base64', 'lenient'),
      ),
    'REPLAY_CHANGE_MISMATCH',
  );
  const previous = changes(db, paper);
  check(!previous?.cancellation, 'REPLAY_CANCELLED');
  const record = { commandId: command.commandId };
  if (report.cancellation) {
    const run = validateRecord('RunRecord', report.cancellation);
    check(
      run.runId === paper.runId &&
        run.cellId === paper.cellId &&
        run.planId === paper.planId &&
        run.state === 'CANCELLED' &&
        BigInt(run.lifecycleEpoch) > BigInt(paper.lifecycleEpoch),
      'REPLAY_RUN_CONFLICT',
    );
    record.cancellation = run;
    record.decisionId = validateRecord('Id', report.decisionId);
    db.prepare("UPDATE replay_cells SET status='CANCELLED',revision=revision+1 WHERE id=?").run(paper.cellId);
  } else {
    const selection = paper.selection;
    const { assessment } = report;
    check(
      selection &&
        assessment?.scopeId === selection.scopeId &&
        assessment.filedListDigest === selection.filedListDigest &&
        Array.isArray(assessment.filedResultRevisions) &&
        digest(assessment.filedResultRevisions) === digest(selection.filedResultRevisions) &&
        assessment.publicationId !== selection.publicationId &&
        assessment.sourceCutDigest !== selection.sourceCutDigest &&
        BigInt(validateRecord('Counter', assessment.edition)) >
          BigInt(previous?.assessment.edition ?? selection.edition),
      'REPLAY_SELECTION_CONFLICT',
    );
    validateRecord('Id', assessment.publicationId);
    validateRecord('Digest', assessment.sourceCutDigest);
    record.assessment = assessment;
    record.review = filedSheet(db, paper) ? 'REFER_FOR_REVIEW' : 'RECONFIRM_SELECTION';
  }
  db.prepare('INSERT INTO replay_changes VALUES(?,?)').run(paper.cellId, JSON.stringify(record));
  return record;
}
export function sheetStatus(db, paper, session, stops, waiting) {
  const sheet = readSheet(session.dir, paper);
  const change = changes(db, paper);
  const issues = [];
  if (!sheet) issues.push('REPLAY_SCORE_SHEET_MISSING');
  if (change?.review) issues.push(change.review);
  if (change?.cancellation) issues.push('REPLAY_CANCELLED');
  if (stops.length) issues.push('REPLAY_PAUSED');
  if (waiting.length) issues.push('REPLAY_OPEN_CASES');
  return { sheet, change, issues };
}

// This receipt opens the first stored score frame in one local review process.
// It cannot be presented to an office service or sent to a connected system.
export function openScoreSheet(db, paper, cell, step, command, session, status) {
  const { payload, operation } = command;
  const { sheet, change, issues } = status;
  check(
    payload.planDigest === digest(paper) && payload.stepId === step.stepId && payload.runId === paper.runId,
    'REPLAY_PLAN_CONFLICT',
  );
  check(
    payload.lifecycleEpoch === (change?.cancellation?.lifecycleEpoch ?? paper.lifecycleEpoch),
    'REPLAY_STALE_EPOCH',
  );
  check(!change?.cancellation, 'REPLAY_CANCELLED');
  if (sheet) {
    const entries = indexPaper(sheet);
    check(entries.size > 0, 'REPLAY_MISSING_SCORES');
    if (paper.selection) {
      const actual = new Set(sheet.entries.map((entry) => entry.participantId));
      check(
        actual.size === paper.selection.filedResultRevisions.length &&
          paper.selection.filedResultRevisions.every((row) => actual.has(row.entryId)),
        'REPLAY_SELECTION_CONFLICT',
      );
    }
  }
  const identity = {
    cellId: cell.id,
    runId: paper.runId,
    stepId: step.stepId,
    planDigest: payload.planDigest,
    controlRevision: String(cell.revision),
    lifecycleEpoch: paper.lifecycleEpoch,
    ownerBootId: session.bootId,
  };
  const loaded = filedSheet(db, paper);
  const expected = loaded ? 'PAUSED' : 'PLANNED';
  check(cell.status === expected, 'REPLAY_NOT_WAITING');
  if (operation === 'PrepareStep') {
    const result = validateRecord('PrepareStepResult', {
      ...identity,
      readinessId: randomUUID(),
      readinessToken: 'score-replay:' + randomUUID(),
      validUntil: command.expiresAt,
      conditions: sheet ? [paper.sheet.digest] : [],
      blockingConditions: issues.map((reason) => ({
        blockId: randomUUID(),
        scope: {
          meetId: paper.sheet.meetId,
          coverage: 'MEET',
          eventIds: [],
          roundIds: [],
          cellIds: [cell.id],
          attemptIds: [],
        },
        reason,
        blockedOperations: ['OPEN_SCORE_FILE'],
        permittedOperations: ['VIEW'],
        resolutionAuthorityPolicyId: paper.policyId,
        releaseEvidenceKinds: ['DOCUMENT'],
        closureOptions: ['RESOLVE', 'REFER'],
        status: 'OPEN',
      })),
    });
    if (!issues.length)
      db.prepare('INSERT INTO replay_previews VALUES(?,?)').run(result.readinessToken, JSON.stringify(result));
    return result;
  }
  check(operation === (loaded ? 'ResumeStep' : 'AuthorizeStep'), 'REPLAY_NOT_WAITING');
  if (issues.length) throw new ApiError(409, issues[0]);
  const row = db.prepare('SELECT record FROM replay_previews WHERE token=?').get(payload.readinessToken);
  const preview = row && JSON.parse(row.record);
  check(
    preview &&
      utcClockTick(preview.validUntil) > Date.now() &&
      Object.entries(identity).every(([key, value]) => preview[key] === value),
    'REPLAY_PREVIEW_EXPIRED',
  );
  if (!loaded)
    db.prepare('INSERT INTO replay_sheets VALUES(?,?,?)').run(cell.id, JSON.stringify(sheet), command.commandId);
  db.prepare("UPDATE replay_cells SET status='ACTIVE',revision=revision+1 WHERE id=?").run(cell.id);
  return {
    cellId: cell.id,
    frameDigest: paper.frames[cell.position],
    sheetDigest: paper.sheet.digest,
    readinessId: preview.readinessId,
    action: loaded ? 'CONTINUED_SCORE_REVIEW' : 'OPENED_SCORE_REVIEW',
  };
}
