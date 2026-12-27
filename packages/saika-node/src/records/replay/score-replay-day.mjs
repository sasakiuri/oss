// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { canonicalWireValue as canonical, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { verificationKey } from '../../venue-sync/venue-authority-fence.mjs';
import { ApiError, validateRecord } from '../../wire.mjs';
import { coversOfficeReserve } from '../authority/office-window.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';
import { decodeSignature, verifySignature } from '../evidence/signed-statement.mjs';

function requireDay(value) {
  if (!value) throw new ApiError(409, 'REPLAY_DAY_MISMATCH');
}
const time = (text) => utcInstantKey(validateRecord('Timestamp', text));
const id = (value) => validateRecord('Id', value);

// Reconstruct the calendar as of the archived review, independent of today's date.
export function checkDayReview(paper, review) {
  const previous = paper.window;
  const grant = review.grant;
  const order = grant?.postponement;
  requireDay(
    previous &&
      order &&
      review.source &&
      review.oldRunId === paper.runId &&
      review.planId === paper.planId &&
      digest(review.source) === digest(paper.sheet),
  );
  // Older reviews record the dates without the desk's check summary.
  requireDay(
    (grant.coversWindow === undefined || grant.coversWindow === true) &&
      (grant.issues === undefined || (Array.isArray(grant.issues) && grant.issues.length === 0)),
  );
  const checked = time(order.appointmentCheckedAt);
  const prior = time(previous.interruptedAt);
  const reopening = time(order.postponedUntil);
  requireDay(
    checked >= reopening &&
      reopening > prior &&
      checked.slice(0, 10) > prior.slice(0, 10) &&
      time(grant.validFrom) <= checked &&
      checked < time(grant.plannedEnd) &&
      time(grant.requiredUntil) <= time(grant.validUntil) &&
      coversOfficeReserve(grant.plannedEnd, grant.requiredUntil),
  );
  requireDay(
    grant.workspaceId === paper.workspaceId &&
      grant.meetId === paper.sheet.meetId &&
      grant.state === 'ACTIVE' &&
      grant.permission === 'schedule-organizer' &&
      id(grant.grantId) === previous.grantId &&
      id(grant.principalId) === previous.principalId &&
      id(order.decisionId) === previous.decisionId &&
      id(order.appointmentId) === previous.appointmentId &&
      validateRecord('Counter', order.appointmentGeneration) === previous.appointmentGeneration &&
      id(review.manifestId) === previous.manifestId &&
      validateRecord('Digest', order.currentManifestDigest) === previous.manifestDigest &&
      order.issuedManifestDigest === previous.manifestDigest &&
      validateRecord('Digest', order.revisedTimetableDigest) === order.suppliedDigest,
  );
  requireDay(['NEW_RUN', 'CONTINUE'].includes(review.mode));
  return {
    mode: review.mode,
    checkedAt: order.appointmentCheckedAt,
    decisionId: order.decisionId,
    previousRunId: paper.runId,
    appointmentId: order.appointmentId,
    grantId: grant.grantId,
    manifestDigest: previous.manifestDigest,
    sourceId: review.source.sourceId,
    reviewDigest: digest(review),
  };
}

export function reviewDay(db, archive, paper, cell, command, session) {
  requireDay(cell.status === 'PAUSED' && paper.window);
  /** @type {any} The signed day review is checked below. */
  let file;
  try {
    const name = join(session.dir, paper.cellId + '.day.json');
    const stat = lstatSync(name);
    requireDay(stat.isFile() && stat.size <= 262144);
    file = parseWireJson(readFileSync(name));
  } catch {
    throw new ApiError(409, 'REPLAY_DAY_REQUIRED');
  }
  const { review, signature } = file;
  requireDay(
    review &&
      typeof signature === 'string' &&
      verifySignature(
        canonical(review),
        verificationKey(archive.reviewerKey),
        decodeSignature(signature, 'base64', 'lenient'),
      ),
  );
  const result = checkDayReview(paper, review);
  const { payload } = command;
  requireDay(
    payload.decisionId === result.decisionId &&
      payload.oldRunId === paper.runId &&
      !db.prepare('SELECT 1 FROM replay_calendar WHERE cell=?').get(cell.id),
  );
  if (command.operation === 'CreateResumptionRun') {
    const next = validateRecord('RunRecord', review.run);
    requireDay(
      result.mode === 'NEW_RUN' &&
        next.runId !== paper.runId &&
        next.runId === payload.newRunId &&
        next.planId === payload.newCollectionPlanId &&
        next.cellId === cell.id &&
        next.ruleManifestId === payload.newRuleManifestId &&
        next.ruleManifestId === review.manifestId &&
        next.state === 'PLANNED' &&
        next.lifecycleEpoch === '0' &&
        next.controlRevision === '0' &&
        !archive.plans.some((p) => p.paper.runId === next.runId),
    );
    result.run = next;
  } else {
    requireDay(result.mode === 'CONTINUE' && !review.run);
    result.runId = paper.runId;
  }
  db.prepare('INSERT INTO replay_calendar VALUES(?,?,?,?)').run(
    cell.id,
    result.run?.runId ?? paper.runId,
    JSON.stringify(file),
    JSON.stringify(result),
  );
  db.prepare('UPDATE replay_cells SET status=?, revision=revision+1 WHERE id=?').run(
    result.run ? 'POSTPONED' : 'ACTIVE',
    cell.id,
  );
  return result;
}
