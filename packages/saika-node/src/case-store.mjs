// SPDX-License-Identifier: MIT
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
  constructor(db, { readOnly = false } = {}) {
    this.db = db;
    if (readOnly) return;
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
  }

  receive(workspace, principal, payload, sourceCommandBytes = null) {
    authorizeClerk(workspace, principal);
    if (payload.scope.meetId !== principal.meetId) throw new ApiError(403, 'SCOPE_DENIED');
    const { principalId, meetId } = principal;
    const { caseId, receiptEvidence, ...facts } = payload;
    const receiptDigest = digest(payload);
    const existing = this.db
      .prepare('SELECT owner, meet_id, receipt_digest, record FROM case_receipts WHERE workspace = ? AND case_id = ?')
      .get(workspace, caseId);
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
    const enteredAt = new Date().toISOString();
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
    this.db
      .prepare(
        `INSERT INTO case_receipts (workspace, case_id, meet_id, owner, receipt_digest, record, source_command)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(workspace, caseId, meetId, principalId, receiptDigest, JSON.stringify(record), sourceCommandBytes);
    return record;
  }

  get(workspace, principal, id) {
    authorizeClerk(workspace, principal);
    return this.#ownedReceipt(workspace, principal, id);
  }

  evidenceScope(workspace, principal, id) {
    if (principal.permission !== 'evidence-submitter' || principal.workspaceId !== workspace)
      throw new ApiError(403, 'ACCESS_DENIED');
    return this.#ownedReceipt(workspace, principal, id).scope;
  }

  #ownedReceipt(workspace, principal, id) {
    const row = this.db
      .prepare('SELECT record FROM case_receipts WHERE workspace = ? AND meet_id = ? AND owner = ? AND case_id = ?')
      .get(workspace, principal.meetId, principal.principalId, id);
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
