// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The exhibition score clock: one registered local score sheet whose attempt clocks the AUTHORIZE_TIME_RELIEF
// effect credits, and the readings of every clock at one instant (exhibition-timing.mjs).
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { createLedgerSection } from '../../ledger/schema.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, requireValue, validateRecord } from '../../wire.mjs';
import { independentAllowance, mergeSpans } from '../cases/filed-intervals.mjs';
import { recordedReceipt } from '../cases/procedure-records.mjs';

import {
  applicationRecords,
  confirmRecordedApplication,
  matchesDecisionOutbox,
  requireCurrentApplicationDecision,
  requireEffectOwnerMandate,
  requireReceiptSet,
  verifyAppliedReceipt,
} from './procedure-case.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

function check(value, code) {
  if (!value) throw new ApiError(409, code);
}

/** @typedef {[number, number]} Span A span [from, until) in milliseconds since the sheet opened. */

/**
 * Selects `amount` milliseconds of `spans` that no `occupied` span covers, earliest first.
 * @param {Span[]} spans
 * @param {Span[]} occupied
 * @param {number} amount
 */
function available(spans, occupied, amount) {
  const selected = [];
  const used = mergeSpans(occupied);
  for (const [from, end] of mergeSpans(spans)) {
    let start = from;
    for (const [left, right] of used) {
      if (left >= end || !amount) break;
      if (right <= start) continue;
      if (start < left) {
        const take = Math.min(left - start, amount);
        selected.push([start, start + take]);
        amount -= take;
      }
      start = Math.max(start, right);
      if (start >= end) break;
    }
    if (end > start && amount) {
      const take = Math.min(end - start, amount);
      selected.push([start, start + take]);
      amount -= take;
    }
  }
  check(amount === 0, 'DUPLICATE_OR_UNSUPPORTED_CLOCK_CREDIT');
  return selected;
}

const sumMs = (spans) => spans.reduce((sum, [a, b]) => sum + b - a, 0);
const validSpan = (from, until) =>
  Number.isSafeInteger(from) && Number.isSafeInteger(until) && from >= 0 && from < until;

export function openExhibitionClocks(db, config, readOnly) {
  const sheet = config.exhibitionClockSheet;
  const exists = hasTable(db, 'exhibition_clock_sheet');
  if (!sheet && !exists) return null;
  if (readOnly) return null;
  check(sheet && sheet.format === 'saika.exhibition-score-clock.v1', 'EXHIBITION_CLOCK_SHEET_REQUIRED');
  validateRecord('Timestamp', sheet.openedAt);
  validateRecord('Id', sheet.eventId);
  validateRecord('Id', sheet.cellId);
  if (sheet.roundId) validateRecord('Id', sheet.roundId);
  validateRecord('Digest', sheet.intervalOriginal);
  const start = Date.parse(sheet.openedAt);
  check(
    new Date(start).toISOString() === sheet.openedAt &&
      start <= Date.now() &&
      Number.isSafeInteger(sheet.durationMs) &&
      sheet.durationMs > 0 &&
      Number.isSafeInteger(start + sheet.durationMs),
    'EXHIBITION_CLOCK_BOUNDS',
  );
  check(Array.isArray(sheet.participants) && sheet.participants.length > 0, 'EXHIBITION_ROSTER_REQUIRED');
  for (const p of sheet.participants) {
    validateRecord('Id', p.personId);
    check(
      Array.isArray(p.frozen) &&
        p.frozen.every((s) => Array.isArray(s) && s.length === 2 && validSpan(...s) && start + s[1] <= Date.now()),
      'EXHIBITION_FREEZE_BOUNDS',
    );
  }
  check(
    new Set(sheet.participants.map((p) => p.personId)).size === sheet.participants.length,
    'EXHIBITION_ROSTER_CONFLICT',
  );
  if (!exists) {
    createLedgerSection(db, 'exhibition-clock');
    db.prepare('INSERT INTO exhibition_clock_sheet VALUES(1,?,?,?,?,?)').run(
      config.workspaceId,
      config.meetId,
      config.nodeId,
      config.ownerEpoch,
      JSON.stringify(sheet),
    );
    const insert = db.prepare('INSERT INTO exhibition_attempt_clocks VALUES(?,?,0)');
    // These identifiers belong solely to this local exhibition score sheet.
    for (const participant of sheet.participants) insert.run(randomUUID(), participant.personId);
  }
  const registration = db.prepare('SELECT * FROM exhibition_clock_sheet').get();
  check(
    registration.workspace === config.workspaceId &&
      registration.meet === config.meetId &&
      registration.owner === config.nodeId &&
      registration.epoch === config.ownerEpoch &&
      isDeepStrictEqual(JSON.parse(registration.config), sheet),
    'EXHIBITION_CLOCK_REGISTRATION_CHANGED',
  );
  return new ExhibitionClocks(db, registration);
}

function creditsFor(db, attempt) {
  return db
    .prepare('SELECT accounting FROM exhibition_clock_credits WHERE attempt=? ORDER BY rowid')
    .all(attempt)
    .map((r) => JSON.parse(r.accounting));
}

export function clockReadings(db) {
  const registration = db.prepare('SELECT * FROM exhibition_clock_sheet').get();
  const sheet = JSON.parse(registration.config);
  const observedAt = new Date();
  const elapsed = Math.max(0, observedAt.getTime() - Date.parse(sheet.openedAt));
  const readings = db
    .prepare('SELECT * FROM exhibition_attempt_clocks ORDER BY rowid')
    .all()
    .map((row) => {
      const p = sheet.participants.find((p) => p.personId === row.person);
      const frozenMs = sumMs(
        mergeSpans(/** @type {Span[]} */ (p.frozen))
          .filter(([from]) => from < elapsed)
          .map(([a, b]) => [a, Math.min(b, elapsed)]),
      );
      const credits = creditsFor(db, row.attempt);
      const compensationMs = credits.reduce((total, x) => total + sumMs(x.compensation), 0);
      const allowanceMs = credits.reduce((total, x) => total + x.allowances.reduce((n, a) => n + sumMs(a.spans), 0), 0);
      return {
        ...row,
        revision: String(row.revision),
        frozenMs,
        compensationMs,
        allowanceMs,
        remainingMs: Math.max(0, sheet.durationMs - elapsed + frozenMs + compensationMs + allowanceMs),
      };
    });
  return {
    observedAt: observedAt.toISOString(),
    workspaceId: registration.workspace,
    meetId: registration.meet,
    ownerNodeId: registration.owner,
    ownerEpoch: registration.epoch,
    openedAt: sheet.openedAt,
    readings,
  };
}

class ExhibitionClocks {
  constructor(db, registration) {
    this.db = db;
    this.registration = registration;
    this.sheet = JSON.parse(registration.config);
  }
  owns(proposal) {
    const r = this.registration,
      targets = proposal.affectedTargets;
    if (
      proposal.scope.meetId !== r.meet ||
      proposal.scope.coverage !== 'TARGETS' ||
      !isDeepStrictEqual(proposal.scope.eventIds, [this.sheet.eventId]) ||
      !isDeepStrictEqual(proposal.scope.cellIds, [this.sheet.cellId]) ||
      !isDeepStrictEqual(proposal.scope.roundIds, this.sheet.roundId ? [this.sheet.roundId] : []) ||
      new Set(targets.map((t) => t.targetId)).size !== targets.length ||
      proposal.effects.length !== targets.length
    )
      return false;
    return targets.every(
      (t) =>
        t.targetKind === 'ATTEMPT' &&
        t.ownerNodeId === r.owner &&
        t.ownerEpoch === r.epoch &&
        proposal.scope.attemptIds.includes(t.targetId) &&
        proposal.effects.filter(
          (e) =>
            e.kind === 'AUTHORIZE_TIME_RELIEF' &&
            isDeepStrictEqual(e.target, t) &&
            isDeepStrictEqual(e.payload.attemptIds, [t.targetId]),
        ).length === 1 &&
        this.db
          .prepare('SELECT 1 FROM exhibition_attempt_clocks WHERE attempt=? AND CAST(revision AS TEXT)=?')
          .get(t.targetId, t.expectedRevision),
    );
  }
  accounting(effect, papers) {
    const attempt = effect.target.targetId,
      prior = creditsFor(this.db, attempt);
    const row = this.db.prepare('SELECT person FROM exhibition_attempt_clocks WHERE attempt=?').get(attempt);
    const p = this.sheet.participants.find((p) => p.personId === row.person);
    const history = Date.now() - Date.parse(this.sheet.openedAt);
    check(
      papers.length &&
        papers.every(
          (x) =>
            x.attemptId === attempt &&
            x.intervalDigest === this.sheet.intervalOriginal &&
            validSpan(Number(x.fromMs), Number(x.untilMs)) &&
            Number(x.untilMs) <= history,
        ),
      'EXHIBITION_CLOCK_SOURCE_MISMATCH',
    );
    const spans = (list) => list.map((x) => [Number(x.fromMs), Number(x.untilMs)]);
    const elapsed = papers.filter((x) => x.kind === 'ELAPSED_CREDIT');
    const claimedFreeze = spans(papers.filter((x) => x.kind === 'DOCUMENTED_FREEZE'));
    const occupied = [...p.frozen, ...claimedFreeze, ...prior.flatMap((x) => x.compensation)];
    check(
      Number.isSafeInteger(Number(effect.payload.compensationMs)) &&
        Number.isSafeInteger(Number(effect.payload.additionalAllowanceMs)),
      'EXHIBITION_CLOCK_BOUNDS',
    );
    const compensation = available(spans(elapsed), occupied, Number(effect.payload.compensationMs));
    const allowancePapers = papers.filter((x) => x.kind === 'SEPARATE_ALLOWANCE');
    const independent = independentAllowance(papers);
    const allowances = [];
    let remaining = Number(effect.payload.additionalAllowanceMs);
    for (const basis of new Set(allowancePapers.map((x) => x.basisDigest))) {
      if (!remaining) break;
      if (!independent(basis, this.sheet.intervalOriginal)) continue;
      const intervals = spans(allowancePapers.filter((x) => x.basisDigest === basis));
      const used = prior.flatMap((x) => x.allowances.filter((a) => a.basis === basis).flatMap((a) => a.spans));
      const unused = sumMs(mergeSpans([...intervals, ...used])) - sumMs(mergeSpans(used));
      const take = Math.min(remaining, unused);
      if (take) allowances.push({ basis, spans: available(intervals, used, take) });
      remaining -= take;
    }
    check(remaining === 0, 'DUPLICATE_OR_UNSUPPORTED_CLOCK_CREDIT');
    return {
      compensation,
      allowances,
      papers: papers.map((x) => x.documentDigest),
      intervalOriginal: this.sheet.intervalOriginal,
    };
  }
  apply(context) {
    const { cmd, decision, actor, outbox, recordActor, verifyEvidence, save, saveStatus, get, current, status } =
      context;
    const { proposal, decisionId } = decision,
      set = digest(proposal.affectedTargets);
    check(
      decision.recordOrigin === 'NATIVE_ISSUANCE' &&
        current.caseRevision === String(BigInt(proposal.expectedCaseRevision) + 1n) &&
        proposal.effects.every((e) => context.policy.permittedEffectKinds.includes(e.kind)),
      'EXHIBITION_CLOCK_DECISION_STALE',
    );
    check(matchesDecisionOutbox(outbox, decision), 'APPLICATION_OUTBOX_MISMATCH');
    const rows = this.db
      .prepare('SELECT effect,receipt FROM exhibition_clock_credits WHERE decision=? ORDER BY rowid')
      .all(decisionId);
    if (cmd.operation === 'ConfirmDecisionApplication') {
      const receiptIds = rows.map((x) => x.receipt);
      requireReceiptSet(
        receiptIds,
        cmd.payload.receiptIds,
        cmd.payload.targetSetDigest === set && rows.length === proposal.effects.length,
      );
      return confirmRecordedApplication(context, {
        decisionId,
        outbox,
        status,
        receiptIds,
        alreadyApplied: status.effectStatus === 'APPLIED',
      });
    }
    const receipt = cmd.payload.receipt,
      effect = proposal.effects.find((e) => e.effectId === receipt.effectId);
    check(effect, 'EXHIBITION_CLOCK_OWNER_REQUIRED');
    requireEffectOwnerMandate(
      actor,
      'AUTHORIZE_TIME_RELIEF',
      { nodeId: this.registration.owner, epoch: this.registration.epoch },
      { code: 'EXHIBITION_CLOCK_OWNER_REQUIRED', status: 409 },
    );
    const t = effect.target;
    verifyAppliedReceipt(
      decision,
      receipt,
      {
        effectId: effect.effectId,
        targetId: t.targetId,
        ownerNodeId: t.ownerNodeId,
        ownerEpoch: t.ownerEpoch,
        resultingRevision: String(BigInt(t.expectedRevision) + 1n),
      },
      { validate: false },
    );
    const previous = rows.find((x) => x.effect === effect.effectId);
    if (previous) return recordedReceipt(get, previous.receipt, receipt);
    check(this.owns({ ...proposal, affectedTargets: [t], effects: [effect] }), 'TARGET_REVISION_STALE');
    const papers = outbox.exhibitionClockPapers[effect.effectId];
    const accounting = this.accounting(effect, papers);
    check(
      receipt.evidenceRefs.some((r) => r.kind === 'DOCUMENT' && r.digest === accounting.intervalOriginal),
      'EXHIBITION_CLOCK_SOURCE_MISMATCH',
    );
    for (const ref of receipt.evidenceRefs) verifyEvidence(ref);
    recordActor();
    this.db
      .prepare('INSERT INTO exhibition_clock_credits VALUES(?,?,?,?,?,?)')
      .run(effect.effectId, cmd.commandId, decisionId, t.targetId, JSON.stringify(receipt), JSON.stringify(accounting));
    this.db.prepare('UPDATE exhibition_attempt_clocks SET revision=revision+1 WHERE attempt=?').run(t.targetId);
    saveStatus(status, {
      effectStatus: 'PARTIALLY_APPLIED',
      pendingTargetIds: status.pendingTargetIds.filter((id) => id !== t.targetId),
    });
    return save('application-receipts', cmd.commandId, 1, receipt);
  }
}

/**
 * RecordDecisionApplication and ConfirmDecisionApplication of exhibition time relief.
 * @param {DeliberationStore} store
 */
export function applyExhibitionClockRelief(store, application) {
  const { cmd, actor, rid, decision, current, policy, get, now } = application;
  const outbox = get('decision-outbox', rid);
  const records = applicationRecords(store, application, { at: now, evidenceScope: decision.proposal.scope });
  requireCurrentApplicationDecision({
    cmd,
    decision,
    current,
    status: records.status,
    allowExternal: true,
    allowManualStay: true,
  });
  const { proposalDigest, ...proposalBody } = decision.proposal;
  requireValue(store.exhibitionClocks && digest(proposalBody) === proposalDigest, 'EXHIBITION_CLOCK_OWNER_REQUIRED');
  return store.exhibitionClocks.apply({
    ...records,
    cmd,
    actor,
    decision,
    current,
    policy,
    outbox,
    get,
  });
}
