// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { approvedAction, historicalMandate } from './authority-registry.mjs';
import { authorityPayloadDigest as digest, containsScope, receiptScopeKey } from './procedure-validation.mjs';
import { readVenueStreams } from './venue-sync/ranges.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

function check(valid, code, status = 409) {
  if (!valid) throw new ApiError(status, code);
}

function registers(config) {
  const result = new Map();
  for (const value of config.receiptDeskRegisters ?? []) {
    const { scope, desks } = validateRecord('ReceivingDeskRegister', value);
    check(scope.meetId === config.meetId && !result.has(receiptScopeKey(scope)), 'INVALID_RECEIPT_DESK_SCOPE');
    const ids = new Set(),
      channels = new Set();
    for (const { deskId, storeEpoch, channel, source } of desks) {
      check(!ids.has(deskId) && channel === channel.trim() && !channels.has(channel), 'INVALID_RECEIPT_DESK_REGISTER');
      if (source === 'LOCAL')
        check(deskId === config.nodeId && storeEpoch === config.ownerEpoch, 'LOCAL_RECEIPT_DESK_IDENTITY_MISMATCH');
      ids.add(deskId);
      channels.add(channel);
    }
    result.set(receiptScopeKey(scope), { scope, desks });
  }
  return result;
}

export class ReceiptCoverage {
  constructor(db, blobs, config) {
    this.db = db;
    this.blobs = blobs;
    this.config = config;
    this.registers = registers(config);
    if (config.mode === 'ACTIVE') {
      // Install the append-only local sequence before accepting a new receipt. Older originals receive
      // one stable position at migration; a retransmission never inserts another case_receipts row.
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='local_receipt_sequence'").get())
        db.exec(`
        CREATE TABLE local_receipt_sequence(seq INTEGER PRIMARY KEY,workspace TEXT NOT NULL,case_id TEXT NOT NULL,
          UNIQUE(workspace,case_id),FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)) STRICT;
        INSERT INTO local_receipt_sequence(workspace,case_id) SELECT workspace,case_id FROM case_receipts ORDER BY rowid;
        CREATE TRIGGER append_local_receipt_seq AFTER INSERT ON case_receipts BEGIN
          INSERT INTO local_receipt_sequence(workspace,case_id) VALUES(NEW.workspace,NEW.case_id); END;
        CREATE TRIGGER preserve_local_receipt_seq_update BEFORE UPDATE ON local_receipt_sequence BEGIN SELECT RAISE(ABORT,'Immutable receipt sequence'); END;
        CREATE TRIGGER preserve_local_receipt_seq_delete BEFORE DELETE ON local_receipt_sequence BEGIN SELECT RAISE(ABORT,'Immutable receipt sequence'); END;`);
      db.exec(`CREATE TABLE IF NOT EXISTS receipt_coverages (
        workspace TEXT NOT NULL,meet TEXT NOT NULL,id TEXT NOT NULL,principal TEXT NOT NULL,
        record TEXT NOT NULL,registration TEXT NOT NULL,approval TEXT NOT NULL,recorded_at TEXT NOT NULL,
        source_command BLOB NOT NULL, PRIMARY KEY(workspace,id)) STRICT;
        CREATE INDEX IF NOT EXISTS receipt_coverage_reader ON receipt_coverages(workspace,meet,principal,id);
        CREATE TRIGGER IF NOT EXISTS preserve_coverage_update BEFORE UPDATE ON receipt_coverages BEGIN SELECT RAISE(ABORT,'Immutable receipt coverage'); END;
        CREATE TRIGGER IF NOT EXISTS preserve_coverage_delete BEFORE DELETE ON receipt_coverages BEGIN SELECT RAISE(ABORT,'Immutable receipt coverage'); END;`);
    }
    this.available = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='receipt_coverages'").get();
  }

  positions(registration) {
    const { db, config } = this;
    const venue = registration.desks.some((d) => d.source === 'VENUE') && config.mode === 'ACTIVE' && config.venueSync;
    const streams = venue ? readVenueStreams(db) : [];
    return registration.desks.map((desk) => {
      let through = null,
        state = 'UNAVAILABLE';
      if (desk.source === 'PAPER') state = 'PAPER_REGISTER';
      if (desk.source === 'LOCAL' && this.available) {
        through = db.prepare('SELECT CAST(COALESCE(MAX(seq),0) AS TEXT) AS n FROM local_receipt_sequence').get().n;
        state = 'OBSERVED';
      }
      if (desk.source === 'VENUE' && venue) {
        const peer = venue.peers.get(desk.deskId);
        const stream = streams.find((s) => s.active && s.node === desk.deskId && s.epoch === desk.storeEpoch);
        if (peer?.receive && peer.epoch === desk.storeEpoch && stream) {
          through = stream.persistedThrough;
          const held = db
            .prepare('SELECT 1 FROM venue_holds WHERE sender=? AND source_epoch=? AND receiver=? AND receiver_epoch=?')
            .get(peer.id, peer.epoch, venue.self.id, venue.self.epoch);
          state = held
            ? 'HELD'
            : through !== stream.highestStoredSeq
              ? 'GAP'
              : through === '0'
                ? 'NO_MARKERS'
                : 'OBSERVED';
        }
      }
      return { ...desk, through, state };
    });
  }

  inputs(key) {
    const registration = this.registers.get(key);
    check(registration && this.config.mode === 'ACTIVE', 'RECEIPT_DESK_REGISTER_UNAVAILABLE');
    return { scopeDigest: key, deskRegisterDigest: digest(registration), desks: this.positions(registration) };
  }

  record(actor, cmd, bytes) {
    const { coverageDigest, ...facts } = cmd.payload.coverage;
    const { scope, deskCuts, unknownChannels, coverageId } = facts;
    check(cmd.targetId === coverageId, 'COVERAGE_ID_MISMATCH', 422);
    check(scope.meetId === actor.meetId, 'SCOPE_DENIED', 403);
    check(coverageDigest === digest(facts), 'COVERAGE_DIGEST_MISMATCH', 422);
    const ref = resourceRef('case-coverages', coverageId);
    const now = Date.now(),
      approval = approvedAction(actor.workspaceId, actor, cmd.operation, digest(cmd.payload), now);
    const prior = this.row(actor, coverageId);
    if (prior) {
      check(JSON.parse(prior.record).coverageDigest === coverageDigest, 'COVERAGE_ID_CONFLICT');
      const earlier = JSON.parse(prior.approval);
      check(
        earlier.deskRegisterDigest === approval.deskRegisterDigest &&
          isDeepStrictEqual(earlier.deskAttestations, approval.deskAttestations),
        'COVERAGE_EVIDENCE_CONFLICT',
      );
      return ref;
    }
    if (
      this.db.prepare('SELECT 1 FROM receipt_coverages WHERE workspace=? AND id=?').get(actor.workspaceId, coverageId)
    )
      throw new ApiError(404, 'NOT_FOUND');
    const inputs = this.inputs(receiptScopeKey(scope)),
      registration = this.registers.get(receiptScopeKey(scope));
    check(approval.deskRegisterDigest === inputs.deskRegisterDigest, 'RECEIPT_DESK_REGISTER_CHANGED');
    const cuts = new Map(deskCuts.map((c) => [c.deskId, c]));
    check(
      cuts.size === deskCuts.length &&
        deskCuts.every((c) => inputs.desks.some((d) => d.deskId === c.deskId && d.storeEpoch === c.storeEpoch)),
      'UNREGISTERED_RECEIPT_CUT',
    );
    check(
      unknownChannels.every((c) => c === c.trim() && c.length) &&
        new Set(unknownChannels).size === unknownChannels.length,
      'INVALID_UNKNOWN_CHANNELS',
      422,
    );
    const attestations = new Map(approval.deskAttestations.map((a) => [a.deskId, a]));
    check(
      attestations.size === deskCuts.length && attestations.size === approval.deskAttestations.length,
      'DESK_ATTESTATION_REQUIRED',
    );
    const hashes = new Set(approval.evidenceRefs.map((r) => r.digest));
    const findPaper = this.db.prepare('SELECT record FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?');
    for (const desk of inputs.desks) {
      const cut = cuts.get(desk.deskId);
      if (!cut) {
        check(unknownChannels.includes(desk.channel), 'UNACCOUNTED_RECEIVING_DESK');
        continue;
      }
      if (desk.source === 'PAPER') check(cut.paperRegisterDigest, 'PAPER_REGISTER_REQUIRED');
      else
        check(
          desk.through !== null &&
            BigInt(cut.through) <= BigInt(desk.through) &&
            (((desk.state === 'OBSERVED' || desk.state === 'NO_MARKERS') && cut.through === desk.through) ||
              unknownChannels.includes(desk.channel)),
          'RECEIPT_CUT_UNVERIFIED',
        );
      const a = attestations.get(desk.deskId);
      check(
        a && a.appointmentId === cut.confirmedByAppointmentId && Date.parse(a.closedAt) <= now,
        'DESK_ATTESTATION_REQUIRED',
      );
      const at = Date.parse(a.closedAt);
      const mandate = historicalMandate(this.db, actor.workspaceId, scope, a, at, at);
      check(
        mandate.personId === a.personId && mandate.eligibleFunctions.includes(cmd.operation),
        'DESK_CONFIRMATION_MANDATE_REQUIRED',
        403,
      );
      for (const r of a.evidenceRefs) hashes.add(r.digest);
      if (cut.paperRegisterDigest) {
        hashes.add(cut.paperRegisterDigest);
        check(a.paperReceipts, 'PAPER_RECONCILIATION_REQUIRED');
        const numbers = new Set(),
          cases = new Set();
        for (const item of a.paperReceipts) {
          check(item.caseId !== null || item.sourceReceiptNumber?.trim(), 'INVALID_PAPER_RECEIPTS', 422);
          if (item.sourceReceiptNumber !== null) {
            check(item.sourceReceiptNumber.trim(), 'INVALID_PAPER_RECEIPTS', 422);
            check(!numbers.has(item.sourceReceiptNumber), 'DUPLICATE_PAPER_RECEIPT');
            numbers.add(item.sourceReceiptNumber);
          }
          if (item.caseId === null) {
            check(unknownChannels.includes(desk.channel), 'PAPER_RECEIPTS_OUTSTANDING');
            continue;
          }
          check(!cases.has(item.caseId), 'DUPLICATE_PAPER_RECEIPT');
          cases.add(item.caseId);
          const row = findPaper.get(actor.workspaceId, actor.meetId, item.caseId);
          const filing = row && JSON.parse(row.record);
          check(
            filing &&
              containsScope(scope, filing.scope) &&
              ['PAPER', 'ORAL'].includes(filing.medium) &&
              item.sourceReceiptNumber === filing.sourceReceiptNumber,
            'PAPER_RECEIPT_NOT_RECONCILED',
          );
        }
      } else check(a.paperReceipts === undefined, 'PAPER_REGISTER_REQUIRED');
    }
    for (const hash of hashes) this.blobs.content(actor.workspaceId, actor.principalId, hash, scope);
    this.db
      .prepare('INSERT INTO receipt_coverages VALUES(?,?,?,?,?,?,?,?,?)')
      .run(
        actor.workspaceId,
        actor.meetId,
        coverageId,
        actor.principalId,
        JSON.stringify(cmd.payload.coverage),
        JSON.stringify(registration),
        JSON.stringify(approval),
        new Date(now).toISOString(),
        bytes,
      );
    return ref;
  }

  row(actor, id) {
    return (
      this.available &&
      this.db
        .prepare(
          'SELECT record,registration,approval,recorded_at FROM receipt_coverages WHERE workspace=? AND meet=? AND principal=? AND id=?',
        )
        .get(actor.workspaceId, actor.meetId, actor.principalId, id)
    );
  }
  get(actor, id) {
    const row = this.row(actor, id);
    check(row, 'NOT_FOUND', 404);
    return JSON.parse(row.record);
  }
  list(actor, after, limit) {
    if (!this.available) return [];
    return this.db
      .prepare(
        'SELECT id FROM receipt_coverages WHERE workspace=? AND meet=? AND principal=? AND id>? ORDER BY id LIMIT ?',
      )
      .all(actor.workspaceId, actor.meetId, actor.principalId, after ?? '', limit)
      .map((r) => r.id);
  }
  review(actor, id) {
    const row = this.row(actor, id);
    check(row, 'NOT_FOUND', 404);
    const coverage = JSON.parse(row.record),
      registration = JSON.parse(row.registration),
      approval = JSON.parse(row.approval);
    const current = this.registers.get(receiptScopeKey(coverage.scope));
    const registerCurrent =
      this.config.mode === 'ACTIVE' && !!current && digest(current) === approval.deskRegisterDigest;
    const desks = this.positions(registration).map((desk) => {
      const cut = coverage.deskCuts.find((c) => c.deskId === desk.deskId);
      const attestation = approval.deskAttestations.find((a) => a.deskId === desk.deskId);
      let state = desk.state;
      if (!cut) state = 'UNCONFIRMED';
      else if (this.config.mode !== 'ACTIVE') state = 'ARCHIVED';
      else if (!registerCurrent) state = 'REGISTER_CHANGED';
      else if (desk.source === 'PAPER') state = 'PAPER_ATTESTED';
      else if (state === 'NO_MARKERS' && cut.through === '0') state = 'ATTESTED_ZERO';
      else if (state === 'OBSERVED') state = cut.through === desk.through ? 'MATCHED' : 'CHANGED';
      let confirmation = null;
      if (attestation) {
        const { paperReceipts, ...signer } = attestation;
        confirmation = {
          ...signer,
          paperReceiptCount: paperReceipts?.length ?? 0,
          pendingPaperCount: paperReceipts?.filter((r) => r.caseId === null).length ?? 0,
        };
      }
      return { ...desk, state, cut: cut ?? null, attestation: confirmation };
    });
    return {
      coverageId: id,
      coverageDigest: coverage.coverageDigest,
      recordedAt: row.recorded_at,
      mode: this.config.mode,
      registerCurrent,
      unknownChannels: coverage.unknownChannels,
      desks,
    };
  }
}

// Bind later pages to the same observed positions and register. The full immutable record is read separately.
export function coverageReviewPage(review, params) {
  const snapshot = 'sha256:' + createHash('sha256').update(JSON.stringify(review)).digest('hex');
  const from = params.get('from') ?? '0';
  check(/^(0|[1-9][0-9]{0,2})$/.test(from) && Number(from) < review.desks.length, 'INVALID_COVERAGE_PAGE', 400);
  if (Number(from) > 0 || params.has('snapshot'))
    check(params.get('snapshot') === snapshot, 'RECEIPT_COVERAGE_CHANGED');
  const end = Number(from) + 16;
  return {
    ...review,
    desks: review.desks.slice(Number(from), end),
    snapshot,
    next: end < review.desks.length ? String(end) : null,
  };
}
