// SPDX-License-Identifier: MIT
import { assessReceiptInterval } from './receipt-clock.mjs';
import { checkRemandReceipt } from './appeal-remand.mjs';
import { readClerkAttribution } from '@sasakiuri/saika-protocol/v3/clerk-attribution';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { ApiError, validateRecord } from './wire.mjs';

function digest(value) {
  const bytes = canonicalizeWireJson(Buffer.from(JSON.stringify(value)));
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

export function authorizeClerk(workspace, principal) {
  if (!principal || principal.permission !== 'case-clerk' || principal.workspaceId !== workspace) {
    throw new ApiError(403, 'ACCESS_DENIED');
  }
  validateRecord('Id', principal.principalId);
  validateRecord('Id', principal.meetId);
}

export class CaseStore {
  #insertReceipt;
  #findReceipt;
  #readOwnedReceipt;

  constructor(db, { readOnly = false } = {}) {
    this.db = db;
    this.hasClockColumn = Boolean(
      db.prepare("SELECT 1 FROM pragma_table_info('case_receipts') WHERE name='recording_clock'").get(),
    );
    if (readOnly) return;
    this.clockEpoch = randomUUID();
    db.exec(`
      CREATE TABLE IF NOT EXISTS case_receipts (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, meet_id TEXT NOT NULL, owner TEXT NOT NULL,
        receipt_digest TEXT NOT NULL, record TEXT NOT NULL CHECK (json_valid(record)), source_command BLOB,
        PRIMARY KEY (workspace, case_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS cases_by_clerk ON case_receipts(workspace, meet_id, owner, case_id);
      CREATE TRIGGER IF NOT EXISTS preserve_case_receipt_update BEFORE UPDATE ON case_receipts
        BEGIN SELECT RAISE(ABORT, 'Immutable case receipt'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_case_receipt_delete BEFORE DELETE ON case_receipts
        BEGIN SELECT RAISE(ABORT, 'Immutable case receipt'); END;
      CREATE TABLE IF NOT EXISTS case_receipt_conflicts (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, receipt_digest TEXT NOT NULL,
        first_seen_at TEXT NOT NULL, incoming_receipt TEXT NOT NULL CHECK (json_valid(incoming_receipt)), source_command BLOB,
        PRIMARY KEY (workspace, case_id, receipt_digest),
        FOREIGN KEY (workspace, case_id) REFERENCES case_receipts (workspace, case_id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_case_conflict_update BEFORE UPDATE ON case_receipt_conflicts
        BEGIN SELECT RAISE(ABORT, 'Immutable case receipt conflict'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_case_conflict_delete BEFORE DELETE ON case_receipt_conflicts
        BEGIN SELECT RAISE(ABORT, 'Immutable case receipt conflict'); END;
    `);
    if (!this.hasClockColumn)
      db.exec(
        'ALTER TABLE case_receipts ADD COLUMN recording_clock TEXT CHECK(recording_clock IS NULL OR json_valid(recording_clock))',
      );
    this.hasClockColumn = true;
  }

  receive(workspace, principal, payload, sourceCommandBytes = null) {
    authorizeClerk(workspace, principal);
    if (payload.scope.meetId !== principal.meetId) throw new ApiError(403, 'SCOPE_DENIED');
    const { principalId, meetId } = principal;
    const { caseId, receiptEvidence, ...facts } = payload;
    const receiptDigest = digest(payload);
    this.#findReceipt ??= this.db.prepare(
      'SELECT owner, meet_id, receipt_digest, record FROM case_receipts WHERE workspace = ? AND case_id = ?',
    );
    const existing = this.#findReceipt.get(workspace, caseId);
    if (existing) {
      if (existing.owner !== principalId || existing.meet_id !== meetId) throw new ApiError(404, 'NOT_FOUND');
      if (existing.receipt_digest === receiptDigest)
        return readClerkAttribution(JSON.parse(existing.record), 'enteredBy');
      this.db
        .prepare(
          `INSERT INTO case_receipt_conflicts
          (workspace, case_id, receipt_digest, first_seen_at, incoming_receipt, source_command)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workspace, case_id, receipt_digest) DO NOTHING`,
        )
        .run(workspace, caseId, receiptDigest, new Date().toISOString(), JSON.stringify(payload), sourceCommandBytes);
      const conflict = new ApiError(409, 'CASE_RECEIPT_CONFLICT');
      conflict.commitState = true;
      throw conflict;
    }

    checkRemandReceipt(this.db, workspace, payload);
    const beforeNs = String(process.hrtime.bigint());
    const enteredAt = new Date().toISOString();
    const sample = { clockEpoch: this.clockEpoch, beforeNs, afterNs: String(process.hrtime.bigint()) };
    const receiptNumber = randomUUID();
    const attribution = { enteredByPrincipalId: principalId, enteredByPersonId: principal.personId ?? null };
    const record = validateRecord('ProcedureCase', {
      caseId,
      ...facts,
      received: receiptEvidence,
      receiptNumber,
      enteredAt,
      ...attribution,
      caseRevision: '1',
      caseDigest: digest({ receiptDigest, receiptNumber, enteredAt, ...attribution }),
      lifecycle: 'OPEN',
      admissibility: 'UNDECIDED',
      decisionHeadId: null,
      relatedCaseIds: [],
    });
    this.#insertReceipt ??= this.db.prepare(
      `INSERT INTO case_receipts (workspace, case_id, meet_id, owner, receipt_digest, record, source_command, recording_clock)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#insertReceipt.run(
      workspace,
      caseId,
      meetId,
      principalId,
      receiptDigest,
      JSON.stringify(record),
      sourceCommandBytes,
      JSON.stringify(sample),
    );
    return record;
  }

  get(workspace, principal, id) {
    authorizeClerk(workspace, principal);
    return this.#ownedReceipt(workspace, principal, id);
  }

  recordingClock(workspace, principal, id) {
    const { receiptNumber, enteredAt } = this.get(workspace, principal, id);
    const stored =
      this.hasClockColumn &&
      this.db.prepare('SELECT recording_clock FROM case_receipts WHERE workspace=? AND case_id=?').get(workspace, id)
        .recording_clock;
    const sequenced = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='local_receipt_sequence'").get();
    const sequence =
      sequenced &&
      this.db
        .prepare('SELECT CAST(seq AS TEXT) AS seq FROM local_receipt_sequence WHERE workspace=? AND case_id=?')
        .get(workspace, id);
    return validateRecord('ReceiptRecordingClock', {
      workspaceId: workspace,
      meetId: principal.meetId,
      caseId: id,
      receiptNumber,
      enteredAt,
      sequence: sequence?.seq ?? null,
      sample: stored ? JSON.parse(stored) : null,
    });
  }

  recordingInterval(workspace, principal, fromId, toId, allowedDriftMs) {
    const from = this.recordingClock(workspace, principal, fromId);
    const to = this.recordingClock(workspace, principal, toId);
    const db = this.db;
    function* intervening() {
      const query =
        db.prepare(`SELECT CAST(s.seq AS TEXT) AS sequence, json_extract(r.record,'$.enteredAt') AS enteredAt,
        r.recording_clock AS sample FROM local_receipt_sequence s JOIN case_receipts r
        ON r.workspace=s.workspace AND r.case_id=s.case_id WHERE s.workspace=? AND r.meet_id=?
        AND s.seq>? AND s.seq<? ORDER BY s.seq`);
      for (const row of query.iterate(workspace, principal.meetId, from.sequence, to.sequence))
        yield { sequence: row.sequence, enteredAt: row.enteredAt, sample: JSON.parse(row.sample) };
    }
    const assessment = assessReceiptInterval(from, to, allowedDriftMs, intervening);
    return validateRecord('ReceiptClockInterval', { from, to, allowedDriftMs, ...assessment });
  }

  evidenceScope(workspace, principal, id) {
    if (principal.permission !== 'evidence-submitter' || principal.workspaceId !== workspace)
      throw new ApiError(403, 'ACCESS_DENIED');
    return this.#ownedReceipt(workspace, principal, id).scope;
  }

  #ownedReceipt(workspace, principal, id) {
    this.#readOwnedReceipt ??= this.db.prepare(
      'SELECT record FROM case_receipts WHERE workspace = ? AND meet_id = ? AND owner = ? AND case_id = ?',
    );
    const row = this.#readOwnedReceipt.get(workspace, principal.meetId, principal.principalId, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    return readClerkAttribution(JSON.parse(row.record), 'enteredBy');
  }

  list(workspace, principal, afterId, limit) {
    authorizeClerk(workspace, principal);
    return this.db
      .prepare(
        `SELECT case_id FROM case_receipts
       WHERE workspace = ? AND meet_id = ? AND owner = ? AND case_id > ? ORDER BY case_id LIMIT ?`,
      )
      .all(workspace, principal.meetId, principal.principalId, afterId ?? '', limit)
      .map((row) => row.case_id);
  }
}
