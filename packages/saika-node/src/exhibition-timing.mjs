// SPDX-License-Identifier: MIT
// @ts-check
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from './procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

function check(value, code) {
  if (!value) throw new ApiError(409, code);
}

function merged(spans) {
  const result = [];
  for (const [start, end] of spans.toSorted(([a], [b]) => a - b)) {
    const previous = result.at(-1);
    if (previous && previous[1] >= start) previous[1] = Math.max(previous[1], end);
    else result.push([start, end]);
  }
  return result;
}

function available(spans, occupied, amount) {
  const selected = [];
  const used = merged(occupied);
  for (const [from, end] of merged(spans)) {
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
  const exists = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='exhibition_clock_sheet'").get();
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
    db.exec(`CREATE TABLE exhibition_clock_sheet(single INTEGER PRIMARY KEY CHECK(single=1), workspace TEXT NOT NULL,
      meet TEXT NOT NULL, owner TEXT NOT NULL, epoch TEXT NOT NULL, config TEXT NOT NULL) STRICT;
    CREATE TABLE exhibition_attempt_clocks(attempt TEXT PRIMARY KEY, person TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL) STRICT;
    CREATE TABLE exhibition_clock_credits(effect TEXT PRIMARY KEY, receipt TEXT UNIQUE NOT NULL, decision TEXT NOT NULL,
      attempt TEXT NOT NULL REFERENCES exhibition_attempt_clocks(attempt), application TEXT NOT NULL, accounting TEXT NOT NULL) STRICT;`);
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
        merged(p.frozen)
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
    const grounds = new Set(papers.filter((x) => x.kind !== 'SEPARATE_ALLOWANCE').map((x) => x.basisDigest));
    const allowances = [];
    let remaining = Number(effect.payload.additionalAllowanceMs);
    for (const basis of new Set(allowancePapers.map((x) => x.basisDigest))) {
      if (!remaining) break;
      if (grounds.has(basis) || basis === this.sheet.intervalOriginal) continue;
      const intervals = spans(allowancePapers.filter((x) => x.basisDigest === basis));
      const used = prior.flatMap((x) => x.allowances.filter((a) => a.basis === basis).flatMap((a) => a.spans));
      const unused = sumMs(merged([...intervals, ...used])) - sumMs(merged(used));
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
    const { cmd, decision, actor, outbox, recordActor, verifyEvidence, save, get, current, status } = context;
    const { proposal, decisionId } = decision,
      set = digest(proposal.affectedTargets);
    check(
      decision.recordOrigin === 'NATIVE_ISSUANCE' &&
        current.caseRevision === String(BigInt(proposal.expectedCaseRevision) + 1n) &&
        proposal.effects.every((e) => context.policy.permittedEffectKinds.includes(e.kind)),
      'EXHIBITION_CLOCK_DECISION_STALE',
    );
    check(
      outbox.decisionId === decisionId &&
        isDeepStrictEqual(
          outbox.effects,
          proposal.effects.map((e) => e.effectId),
        ),
      'APPLICATION_OUTBOX_MISMATCH',
    );
    const rows = this.db
      .prepare('SELECT effect,receipt FROM exhibition_clock_credits WHERE decision=? ORDER BY rowid')
      .all(decisionId);
    if (cmd.operation === 'ConfirmDecisionApplication') {
      check(
        cmd.payload.targetSetDigest === set &&
          rows.length === proposal.effects.length &&
          isDeepStrictEqual(rows.map((x) => x.receipt).sort(), [...cmd.payload.receiptIds].sort()),
        'APPLICATION_RECEIPT_SET_MISMATCH',
      );
      if (status.effectStatus === 'APPLIED') return resourceRef('decision-status', decisionId);
      recordActor();
      const revision = this.db
        .prepare(
          "SELECT MAX(version) AS v FROM procedure_records WHERE workspace=? AND id=? AND kind='decision-outbox'",
        )
        .get(cmd.workspaceId, decisionId).v;
      save('decision-outbox', decisionId, BigInt(revision) + 1n, {
        ...outbox,
        applicationState: 'APPLIED',
        applicationReceiptIds: rows.map((x) => x.receipt),
      });
      const next = String(BigInt(status.statusRevision) + 1n);
      return save('decision-status', decisionId, next, {
        ...status,
        statusRevision: next,
        pendingTargetIds: [],
        effectStatus: 'APPLIED',
      });
    }
    const receipt = cmd.payload.receipt,
      effect = proposal.effects.find((e) => e.effectId === receipt.effectId);
    check(
      effect &&
        actor.exhibitionClockOwner?.nodeId === this.registration.owner &&
        actor.exhibitionClockOwner?.epoch === this.registration.epoch,
      'EXHIBITION_CLOCK_OWNER_REQUIRED',
    );
    const t = effect.target,
      expected = {
        decisionId,
        decisionRevision: decision.decisionRevision,
        proposalDigest: proposal.proposalDigest,
        targetSetDigest: set,
        effectId: effect.effectId,
        targetId: t.targetId,
        ownerNodeId: t.ownerNodeId,
        ownerEpoch: t.ownerEpoch,
        applicationRevision: '1',
        resultingRevision: String(BigInt(t.expectedRevision) + 1n),
        status: 'APPLIED',
        evidenceRefs: receipt.evidenceRefs,
      };
    check(isDeepStrictEqual(expected, receipt), 'APPLICATION_RECEIPT_MISMATCH');
    const previous = rows.find((x) => x.effect === effect.effectId);
    if (previous) {
      check(isDeepStrictEqual(get('application-receipts', previous.receipt), receipt), 'APPLICATION_RECEIPT_CONFLICT');
      return resourceRef('application-receipts', previous.receipt);
    }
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
    const nextStatus = String(BigInt(status.statusRevision) + 1n);
    save('decision-status', decisionId, nextStatus, {
      ...status,
      statusRevision: nextStatus,
      effectStatus: 'PARTIALLY_APPLIED',
      pendingTargetIds: status.pendingTargetIds.filter((id) => id !== t.targetId),
    });
    return save('application-receipts', cmd.commandId, 1, receipt);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const db = new DatabaseSync(resolve(process.argv[2]), { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    console.log(JSON.stringify(clockReadings(db), null, 2));
  } finally {
    db.close();
  }
}
