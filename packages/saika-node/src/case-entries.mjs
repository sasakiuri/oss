// SPDX-License-Identifier: MIT
import { readClerkAttribution } from '@sasakiuri/saika-protocol/v3/clerk-attribution';
import { createHash } from 'node:crypto';
import { canonicalizeWireJson, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { authorizeClerk } from './case-store.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

export function casePartySources(db, workspace, receipt, revision) {
  return {
    REPORTER: [receipt.reportedByRef],
    REPRESENTATIVE: [receipt.representation?.representativeRef],
    PARTY_SUBMITTERS: db
      .prepare(
        "SELECT DISTINCT json_extract(CAST(record_bytes AS TEXT),'$.partyId') AS id FROM case_entries WHERE workspace=? AND case_id=? AND revision<=? AND operation='RecordPartySubmission'",
      )
      .all(workspace, receipt.caseId, BigInt(revision))
      .map((row) => row.id),
  };
}

export function citedAtFreeze(db, workspace, current, proposal, digest) {
  const cited = (refs) => refs.some((r) => r.kind === 'DOCUMENT' && r.digest === digest);
  if (cited(current.evidenceRefs)) return true;
  const cut = db
    .prepare("SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='evidence-cuts' AND id=?")
    .get(workspace, current.caseId, proposal.evidenceCutId);
  if (!cut) return false;
  const frozen = JSON.parse(cut.record);
  if (frozen.cutDigest !== proposal.evidenceCutDigest) return false;
  const submissions = db.prepare(
    "SELECT record_bytes FROM case_entries WHERE workspace=? AND case_id=? AND operation='RecordPartySubmission' AND entry_id IN (SELECT value FROM json_each(?))",
  );
  for (const entry of submissions.iterate(workspace, current.caseId, JSON.stringify(frozen.partySubmissionIds))) {
    const paper = parseWireJson(entry.record_bytes);
    if (paper.submissionKind === 'EVIDENCE' && cited(paper.evidenceRefs)) return true;
  }
  return false;
}

const entryKinds = {
  RecordPartySubmission: { kind: 'PARTY_SUBMISSION', state: 'RECEIVED_PENDING_REVIEW' },
  RecordExternalDecisionEvidence: { kind: 'EXTERNAL_DECISION_EVIDENCE', state: 'UNVERIFIED_EXTERNAL_FACT' },
};

function canonicalBytes(value) {
  return canonicalizeWireJson(Buffer.from(JSON.stringify(value)));
}

function sha256(bytes) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

const authorizedEntries = `FROM case_entries e
  JOIN case_receipts c ON c.workspace=e.workspace AND c.case_id=e.case_id
  WHERE e.workspace=? AND c.meet_id=? AND c.owner=?`;

export class CaseEntries {
  constructor(db, { cases, blobs, readOnly = false }) {
    this.db = db;
    this.cases = cases;
    this.blobs = blobs;
    this.readOnly = readOnly;
    if (!readOnly) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS case_entries (
          workspace TEXT NOT NULL, case_id TEXT NOT NULL, entry_id TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK(revision >= 2), case_digest TEXT NOT NULL,
          operation TEXT NOT NULL CHECK(operation IN ('RecordPartySubmission','RecordExternalDecisionEvidence')),
          facts_digest TEXT NOT NULL, record_digest TEXT NOT NULL, record_bytes BLOB NOT NULL, source_command BLOB NOT NULL,
          PRIMARY KEY(workspace,entry_id),
          UNIQUE(workspace,case_id,revision),
          UNIQUE(workspace,case_id,operation,facts_digest),
          FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS case_entry_content ON case_entries(workspace,record_digest);
        CREATE TRIGGER IF NOT EXISTS preserve_case_entry_update BEFORE UPDATE ON case_entries
          BEGIN SELECT RAISE(ABORT,'Immutable case entry'); END;
        CREATE TRIGGER IF NOT EXISTS preserve_case_entry_delete BEFORE DELETE ON case_entries
          BEGIN SELECT RAISE(ABORT,'Immutable case entry'); END;
      `);
    }
    this.available = Boolean(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='case_entries'").get(),
    );
  }

  getCase(workspace, principal, caseId) {
    const record = this.project(workspace, this.cases.get(workspace, principal, caseId));
    if (!record.relatedCaseIds.length) return record;
    const relatedCaseIds = this.db
      .prepare(
        `SELECT case_id FROM case_receipts WHERE workspace=? AND meet_id=? AND owner=?
      AND case_id IN (SELECT value FROM json_each(?)) ORDER BY case_id`,
      )
      .all(workspace, principal.meetId, principal.principalId, JSON.stringify(record.relatedCaseIds))
      .map((row) => row.case_id);
    return { ...record, relatedCaseIds };
  }

  // Callers authorize the immutable receipt first. Private submissions and procedural changes share one revision sequence.
  project(workspace, storedReceipt) {
    const receipt = readClerkAttribution(storedReceipt, 'enteredBy');
    const { caseId } = receipt;
    if (!this.available) return receipt;
    const head = this.db
      .prepare(
        `SELECT CAST(revision AS TEXT) AS revision, case_digest
      FROM case_entries WHERE workspace=? AND case_id=? ORDER BY case_entries.revision DESC LIMIT 1`,
      )
      .get(workspace, caseId);
    const changes =
      this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='procedure_case_changes'").get() &&
      this.db
        .prepare(
          'SELECT record FROM procedure_case_changes WHERE workspace=? AND case_id=? ORDER BY revision DESC LIMIT 1',
        )
        .get(workspace, caseId);
    const current = changes ? { ...receipt, ...JSON.parse(changes.record) } : receipt;
    return head && BigInt(head.revision) > BigInt(current.caseRevision)
      ? { ...current, caseRevision: head.revision, caseDigest: head.case_digest }
      : current;
  }

  append(workspace, principal, command, rawBytes) {
    if (this.readOnly) throw new ApiError(403, 'READ_ONLY_MODE');
    if (!this.db.isTransaction) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const ref = this.#append(workspace, principal, command, rawBytes);
        this.db.exec('COMMIT');
        return ref;
      } catch (error) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
        throw error;
      }
    }
    return this.#append(workspace, principal, command, rawBytes);
  }

  #append(workspace, principal, { operation, payload, commandId }, rawBytes) {
    if (!Object.hasOwn(entryKinds, operation)) throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
    const { caseId, expectedCaseRevision, ...facts } = payload;
    const current = this.getCase(workspace, principal, caseId);
    const factsDigest = sha256(canonicalBytes(facts));
    const previous = this.db
      .prepare(`SELECT entry_id FROM case_entries WHERE workspace=? AND case_id=? AND operation=? AND facts_digest=?`)
      .get(workspace, caseId, operation, factsDigest);
    if (previous) return resourceRef('ledger-outcomes', previous.entry_id);
    if (current.lifecycle === 'CLOSED') throw new ApiError(409, 'CASE_CLOSED');
    if (operation === 'RecordPartySubmission' && expectedCaseRevision !== current.caseRevision) {
      throw new ApiError(409, 'CASE_REVISION_MISMATCH');
    }
    if (operation === 'RecordExternalDecisionEvidence') {
      // Existence of an owned, verified original establishes byte provenance only.
      this.blobs.content(workspace, principal.principalId, payload.documentDigest, current.scope);
    }
    const revision = BigInt(current.caseRevision) + 1n;
    if (revision > 9223372036854775807n) throw new ApiError(409, 'REVISION_EXHAUSTED');
    const record = canonicalBytes({
      operation,
      workspaceId: workspace,
      caseId,
      entryId: commandId,
      ...validateRecord('CaseEntryRecorder', {
        recordedByPrincipalId: principal.principalId,
        recordedByPersonId: principal.personId ?? null,
      }),
      enteredAt: new Date().toISOString(),
      ...facts,
    });
    const recordDigest = sha256(record);
    const caseDigest = sha256(
      canonicalBytes({ previousCaseDigest: current.caseDigest, revision: String(revision), recordDigest }),
    );
    this.db
      .prepare(
        `INSERT INTO case_entries
      (workspace,case_id,entry_id,revision,case_digest,operation,facts_digest,record_digest,record_bytes,source_command)
      VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(workspace, caseId, commandId, revision, caseDigest, operation, factsDigest, recordDigest, record, rawBytes);
    return resourceRef('ledger-outcomes', commandId);
  }

  get(workspace, principal, id) {
    authorizeClerk(workspace, principal);
    const row =
      this.available &&
      this.db
        .prepare(
          `SELECT e.case_id,e.operation,e.record_digest,CAST(e.revision AS TEXT) AS revision
      ${authorizedEntries} AND e.entry_id=?`,
        )
        .get(workspace, principal.meetId, principal.principalId, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    const { kind, state } = entryKinds[row.operation];
    return validateRecord('LedgerOutcome', {
      resourceId: id,
      resourceKind: kind,
      revision: row.revision,
      recordDigest: row.record_digest,
      state,
      relatedRefs: [resourceRef('cases', row.case_id)],
      blockingConditionIds: [],
    });
  }

  list(workspace, principal, afterId, limit, caseId = null) {
    authorizeClerk(workspace, principal);
    if (!this.available) return [];
    if (caseId !== null) {
      return this.db
        .prepare(
          `SELECT e.entry_id ${authorizedEntries} AND e.case_id=?
        AND (? IS NULL OR e.revision > (SELECT previous.revision FROM case_entries previous
          WHERE previous.workspace = e.workspace AND previous.case_id = e.case_id AND previous.entry_id=?))
        ORDER BY e.revision LIMIT ?`,
        )
        .all(workspace, principal.meetId, principal.principalId, caseId, afterId ?? null, afterId ?? null, limit)
        .map((row) => row.entry_id);
    }
    return this.db
      .prepare(`SELECT e.entry_id ${authorizedEntries} AND e.entry_id>? ORDER BY e.entry_id LIMIT ?`)
      .all(workspace, principal.meetId, principal.principalId, afterId ?? '', limit)
      .map((row) => row.entry_id);
  }

  content(workspace, principal, digest) {
    authorizeClerk(workspace, principal);
    const row =
      this.available &&
      this.db
        .prepare(`SELECT e.record_bytes ${authorizedEntries} AND e.record_digest=? LIMIT 1`)
        .get(workspace, principal.meetId, principal.principalId, digest);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    return { size: row.record_bytes.byteLength, chunks: [row.record_bytes] };
  }
}
