// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';

import { readClerkAttribution } from '@sasakiuri/saika-protocol/v3/clerk-attribution';
import { canonicalWireValue, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { hasTable, writeTransaction } from '../../ledger/ledger-transaction.mjs';
import { validNewEvidenceTime } from '../../procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';

import { authorizeClerk } from './case-store.mjs';
import { prepareLatestCaseChange, procedureRecord } from './procedure-records.mjs';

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

/**
 * The documents of a case's record frozen by `cut`: those the receipt cites and those cited by the evidence
 * submissions the cut includes. The caller decides whether the cut is the one a proposal names.
 */
export function frozenDocuments(db, workspace, current, cut) {
  const documents = new Set();
  const collect = (refs) => {
    for (const ref of refs) if (ref.kind === 'DOCUMENT') documents.add(ref.digest);
  };
  collect(current.evidenceRefs);
  const submissions = db.prepare(
    "SELECT record_bytes FROM case_entries WHERE workspace=? AND case_id=? AND operation='RecordPartySubmission' AND entry_id IN (SELECT value FROM json_each(?))",
  );
  for (const entry of submissions.iterate(workspace, current.caseId, JSON.stringify(cut.partySubmissionIds))) {
    /** @type {any} The submission is read by its kind below. */
    const paper = parseWireJson(entry.record_bytes);
    if (paper.submissionKind === 'EVIDENCE') collect(paper.evidenceRefs);
  }
  return documents;
}

/** Whether the receipt, or the evidence cut the proposal names and pins by digest, cites the document `digest`. */
export function citedAtFreeze(db, workspace, current, proposal, digest) {
  if (current.evidenceRefs.some((r) => r.kind === 'DOCUMENT' && r.digest === digest)) return true;
  const cut = procedureRecord(db, workspace, 'evidence-cuts', proposal.evidenceCutId);
  if (cut?.caseId !== current.caseId || cut.value.cutDigest !== proposal.evidenceCutDigest) return false;
  return frozenDocuments(db, workspace, current, cut.value).has(digest);
}

const entryKinds = {
  RecordPartySubmission: { kind: 'PARTY_SUBMISSION', state: 'RECEIVED_PENDING_REVIEW' },
  RecordExternalDecisionEvidence: { kind: 'EXTERNAL_DECISION_EVIDENCE', state: 'UNVERIFIED_EXTERNAL_FACT' },
};

function sha256(bytes) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

const authorizedEntries = `FROM case_entries e
  JOIN case_receipts c ON c.workspace=e.workspace AND c.case_id=e.case_id
  WHERE e.workspace=? AND c.meet_id=? AND c.owner=?`;

export class CaseEntries {
  #readHead;
  #readChange;

  /**
   * @param {import('node:sqlite').DatabaseSync} db
   * @param {{ cases?: import('./case-store.mjs').CaseStore, blobs?: import('../evidence/blob-store.mjs').BlobStore,
   *   readOnly?: boolean, clock?: () => number }} collaborators
   */
  constructor(db, { cases, blobs, readOnly = false, clock = () => Date.now() }) {
    this.db = db;
    this.clock = clock;
    this.cases = cases;
    this.blobs = blobs;
    this.readOnly = readOnly;
    this.available = hasTable(db, 'case_entries');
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
  /** @returns {import('@sasakiuri/saika-protocol/v3').ProcedureCase} */
  project(workspace, storedReceipt) {
    const receipt = /** @type {import('@sasakiuri/saika-protocol/v3').ProcedureCase} */ (
      readClerkAttribution(storedReceipt, 'enteredBy')
    );
    const { caseId } = receipt;
    if (!this.available) return receipt;
    this.#readHead ??= this.db.prepare(
      `SELECT CAST(revision AS TEXT) AS revision, case_digest
       FROM case_entries WHERE workspace=? AND case_id=? ORDER BY case_entries.revision DESC LIMIT 1`,
    );
    const head = /** @type {{ revision: string, case_digest: string } | undefined} */ (
      this.#readHead.get(workspace, caseId)
    );
    this.#readChange ??= prepareLatestCaseChange(this.db);
    const changes = this.#readChange?.(workspace, caseId);
    const current = changes ? { ...receipt, ...changes } : receipt;
    return head && BigInt(head.revision) > BigInt(current.caseRevision)
      ? { ...current, caseRevision: head.revision, caseDigest: head.case_digest }
      : current;
  }

  append(workspace, principal, command, rawBytes) {
    if (this.readOnly) throw new ApiError(403, 'READ_ONLY_MODE');
    return writeTransaction(this.db, () => this.#append(workspace, principal, command, rawBytes));
  }

  #append(workspace, principal, { operation, payload, commandId }, rawBytes) {
    if (!Object.hasOwn(entryKinds, operation)) throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
    const { caseId, expectedCaseRevision, ...facts } = payload;
    const current = this.getCase(workspace, principal, caseId);
    const factsDigest = wireDigest(facts);
    const previous = this.db
      .prepare(`SELECT entry_id FROM case_entries WHERE workspace=? AND case_id=? AND operation=? AND facts_digest=?`)
      .get(workspace, caseId, operation, factsDigest);
    if (previous) return resourceRef('ledger-outcomes', previous.entry_id);
    if (current.lifecycle === 'CLOSED') throw new ApiError(409, 'CASE_CLOSED');
    if (operation === 'RecordPartySubmission' && expectedCaseRevision !== current.caseRevision) {
      throw new ApiError(409, 'CASE_REVISION_MISMATCH');
    }
    if (operation === 'RecordExternalDecisionEvidence') {
      if (!validNewEvidenceTime(payload.claimedDecisionTime)) throw new ApiError(422, 'INVALID_RECORD');
      // Existence of an owned, verified original establishes byte provenance only.
      this.blobs.content(workspace, principal.principalId, payload.documentDigest, current.scope);
    }
    const revision = BigInt(current.caseRevision) + 1n;
    if (revision > 9223372036854775807n) throw new ApiError(409, 'REVISION_EXHAUSTED');
    const record = canonicalWireValue({
      operation,
      workspaceId: workspace,
      caseId,
      entryId: commandId,
      ...validateRecord('CaseEntryRecorder', {
        recordedByPrincipalId: principal.principalId,
        recordedByPersonId: principal.personId ?? null,
      }),
      enteredAt: new Date(this.clock()).toISOString(),
      ...facts,
    });
    const recordDigest = sha256(record);
    const caseDigest = wireDigest({ previousCaseDigest: current.caseDigest, revision: String(revision), recordDigest });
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
        .map((row) => /** @type {string} */ (row.entry_id));
    }
    return this.db
      .prepare(`SELECT e.entry_id ${authorizedEntries} AND e.entry_id>? ORDER BY e.entry_id LIMIT ?`)
      .all(workspace, principal.meetId, principal.principalId, afterId ?? '', limit)
      .map((row) => /** @type {string} */ (row.entry_id));
  }

  content(workspace, principal, digest) {
    authorizeClerk(workspace, principal);
    const row =
      this.available &&
      this.db
        .prepare(`SELECT e.record_bytes ${authorizedEntries} AND e.record_digest=? LIMIT 1`)
        .get(workspace, principal.meetId, principal.principalId, digest);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    const bytes = /** @type {Uint8Array} */ (row.record_bytes);
    return { size: bytes.byteLength, chunks: [bytes] };
  }
}
