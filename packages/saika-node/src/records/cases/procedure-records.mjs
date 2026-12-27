// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The procedure tables of a ledger, owned by this module.
// - procedure_records: immutable, versioned records of a case's procedure (routing, cuts, panels, proposals,
//   decisions with their status, outbox and receipts). A new version follows the head of its record on the same
//   case; the first version of a record may be any number. Public kinds are checked against the wire contract.
// - procedure_case_changes: the case revisions procedures add between the case's entries (case-entries.mjs merges
//   both sequences).
// - procedure_commands: the commands that changed procedure records, with their source bytes.
// Procedures, registers and readers find heads and write these tables through the functions below. Queries that
// select records by their contents stay with the module that knows those contents.
import { isDeepStrictEqual } from 'node:util';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, requireValue, resourceRef, validateRecord } from '../../wire.mjs';

const maxRevision = 9223372036854775807n;

/**
 * Resources in capability order. A stored record can have a different schema from its public projection.
 * @type {Readonly<Record<string,{ revisions?: boolean, storageSchema?: string, storedKind?:string }>>}
 */
export const publicProcedureKinds = Object.freeze({
  cases: {},
  'evidence-cuts': {},
  panels: { revisions: true },
  'decision-proposals': {},
  deliberations: { storageSchema: 'DeliberationRecord' },
  'ballot-cuts': { storageSchema: 'SealedBallotCut' },
  'individual-reviews': { storedKind: 'decision-proposals' },
  advancements: { revisions: true },
  decisions: {},
  'external-verifications': {},
  'decision-status': {},
  consultations: {},
  notices: {},
  'application-receipts': {},
});

/** @param {bigint} revision */
function checkRevision(revision) {
  if (revision > maxRevision) throw new ApiError(409, 'REVISION_EXHAUSTED');
}

/**
 * The latest version of a procedure record, or the given version.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {string} kind
 * @param {string} id
 * @param {bigint | null} [version]
 * @returns {{ caseId: string, value: any, version: string } | undefined}
 */
export function procedureRecord(db, workspace, kind, id, version = null) {
  const row = /** @type {{ case_id: string, record: string, revision: string } | undefined} */ (
    db
      .prepare(
        'SELECT case_id,record,CAST(version AS TEXT) AS revision FROM procedure_records WHERE workspace=? AND kind=? AND id=? AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1',
      )
      .get(workspace, kind, id, version, version)
  );
  return row && { caseId: row.case_id, value: JSON.parse(row.record), version: row.revision };
}

/**
 * @typedef {object} RecordVersion
 * @property {string} caseId The case the record belongs to.
 * @property {string} kind
 * @property {string} id
 * @property {any} record The stored value.
 * @property {string} actor The person who recorded it.
 * @property {string} at The recording time (ISO 8601).
 */

/**
 * Saves `version` of a record. It must be the version after the head, which belongs to `previousCaseId`, or the
 * record must be new. Returns the record's resource reference for public kinds, otherwise null.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {RecordVersion & { version: string | number | bigint, previousCaseId?: string }} value
 */
export function saveProcedureRecord(
  db,
  workspace,
  { caseId, kind, id, version, record, actor, at, previousCaseId = caseId },
) {
  const revision = BigInt(version);
  checkRevision(revision);
  const head = procedureRecord(db, workspace, kind, id);
  if (head && !(head.caseId === previousCaseId && BigInt(head.version) + 1n === revision))
    throw new ApiError(409, 'RECORD_VERSION_CONFLICT');
  const ref = Object.hasOwn(publicProcedureKinds, kind) ? resourceRef(kind, id) : null;
  if (ref) validateRecord(/** @type {any} */ (publicProcedureKinds[kind].storageSchema ?? ref.schemaId), record);
  db.prepare('INSERT INTO procedure_records VALUES (?,?,?,?,?,?,?,?)').run(
    workspace,
    caseId,
    kind,
    id,
    revision,
    actor,
    at,
    JSON.stringify(record),
  );
  return ref;
}

/**
 * Saves the version after a record's head on the same case, or its first version (1).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {RecordVersion} value
 */
export function saveNextProcedureRecord(db, workspace, value) {
  const head = procedureRecord(db, workspace, value.kind, value.id);
  return saveProcedureRecord(db, workspace, { ...value, version: head ? BigInt(head.version) + 1n : 1n });
}

/**
 * The receipt of applying one effect of a decision to one target in full, at the first application revision, in
 * the key order application receipts are stored in.
 * @param {{ decisionId: string, decisionRevision: string, proposal: any }} decision
 * @param {{ effectId: string, targetId: string, ownerNodeId: string, ownerEpoch: string, resultingRevision: string,
 *   evidenceRefs: any[] }} application
 */
export function appliedReceipt(
  decision,
  { effectId, targetId, ownerNodeId, ownerEpoch, resultingRevision, evidenceRefs },
) {
  return {
    decisionId: decision.decisionId,
    decisionRevision: decision.decisionRevision,
    proposalDigest: decision.proposal.proposalDigest,
    targetSetDigest: digest(decision.proposal.affectedTargets),
    effectId,
    targetId,
    ownerNodeId,
    ownerEpoch,
    applicationRevision: '1',
    resultingRevision,
    status: 'APPLIED',
    evidenceRefs,
  };
}

/**
 * Answers a repeated application with the receipt recorded under `id`, which must be the same receipt.
 * @param {(kind: string, id: string) => unknown} get Reads a procedure record's value.
 * @param {string} id
 * @param {object} receipt
 */
export function recordedReceipt(get, id, receipt) {
  requireValue(isDeepStrictEqual(get('application-receipts', id), receipt), 'APPLICATION_RECEIPT_CONFLICT');
  return resourceRef('application-receipts', id);
}

/**
 * Saves the decision status after `status`, which must be the head. Its statusRevision is its record version.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {{ caseId: string, status: any, changes: object, actor: string, at: string }} value
 */
export function saveDecisionStatus(db, workspace, { caseId, status, changes, actor, at }) {
  const version = BigInt(status.statusRevision) + 1n;
  return saveProcedureRecord(db, workspace, {
    caseId,
    kind: 'decision-status',
    id: status.decisionId,
    version,
    record: { ...status, ...changes, statusRevision: String(version) },
    actor,
    at,
  });
}

/**
 * Records the command that changes a case's procedure records.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {string} caseId
 * @param {{ commandId: string, personId: string, principalId: string, at: string, bytes: Uint8Array }} command
 */
export function recordProcedureCommand(db, workspace, caseId, { commandId, personId, principalId, at, bytes }) {
  db.prepare('INSERT INTO procedure_commands VALUES (?,?,?,?,?,?,?)').run(
    workspace,
    caseId,
    commandId,
    personId,
    principalId,
    at,
    bytes,
  );
}

/**
 * Prepare a lookup for repeated case projections. Older ledgers can lack the procedure tables.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {((workspace: string, caseId: string) => Partial<import('@sasakiuri/saika-protocol/v3').ProcedureCase> | undefined) | undefined}
 */
export function prepareLatestCaseChange(db) {
  if (!hasTable(db, 'procedure_case_changes')) return undefined;
  const read = db.prepare(
    'SELECT record FROM procedure_case_changes WHERE workspace=? AND case_id=? ORDER BY revision DESC LIMIT 1',
  );
  return (workspace, caseId) => {
    const row = /** @type {{ record: string } | undefined} */ (read.get(workspace, caseId));
    return row && JSON.parse(row.record);
  };
}

/**
 * The latest procedural change of a case's state, or undefined (also when the ledger has no procedure tables).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {string} caseId
 * @returns {Partial<import('@sasakiuri/saika-protocol/v3').ProcedureCase> | undefined}
 */
export function latestCaseChange(db, workspace, caseId) {
  return prepareLatestCaseChange(db)?.(workspace, caseId);
}

/**
 * Adds the case revision after `current` (the case as projected) with the procedure state in `patch`, and returns
 * the stored change. Its digest chains the previous case digest and `event`.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {any} current
 * @param {object} patch
 * @param {object} event
 */
export function appendCaseChange(db, workspace, current, patch, event) {
  const version = BigInt(current.caseRevision) + 1n;
  checkRevision(version);
  const record = {
    lifecycle: current.lifecycle,
    admissibility: current.admissibility,
    decisionHeadId: current.decisionHeadId,
    relatedCaseIds: current.relatedCaseIds,
    ...(current.referral && { referral: current.referral }),
    ...(current.closureRecord && { closureRecord: current.closureRecord }),
    ...(current.reconsideration && { reconsideration: current.reconsideration }),
    ...(current.appealAdmissionDecisionId && { appealAdmissionDecisionId: current.appealAdmissionDecisionId }),
    ...patch,
    caseRevision: String(version),
    caseDigest: digest({ previous: current.caseDigest, event }),
  };
  db.prepare('INSERT INTO procedure_case_changes VALUES (?,?,?,?)').run(
    workspace,
    current.caseId,
    version,
    JSON.stringify(record),
  );
  return record;
}

/** The closures of a case on its own decision. */
export const decisionClosures = ['RESOLVED', 'WITHDRAWAL_ACCEPTED', 'INADMISSIBLE'];
export function isDecisionClosure(lifecycle, closure) {
  return lifecycle === 'CLOSED' && decisionClosures.includes(closure);
}
export function hasDecisionClosure(current) {
  return isDecisionClosure(current.lifecycle, current.closureRecord?.closure);
}

// Decision status predicates. A status is the head record of 'decision-status' for its decision; readers compose
// these names, so a check that leaves one out states so.
/**
 * The status names `decisionId` as the current head of its decision and is under no review.
 * @param {any} status
 * @param {string} decisionId
 */
export function isCurrentDecision(status, decisionId) {
  return status.currentHeadId === decisionId && status.reviewStatus === 'CURRENT';
}
/** No effect of the decision is stayed. @param {any} status */
export function isUnstayed(status) {
  return !status.stayedEffectIds.length;
}
/** Every effect of the decision is applied. @param {any} status */
export function isApplied(status) {
  return status.effectStatus === 'APPLIED';
}
/** Every required recipient has received the decision. @param {any} status */
export function isServed(status) {
  return status.noticeState === 'RECIPIENTS_CONFIRMED';
}
/**
 * A released ruling: current, unstayed, applied and served.
 * @param {any} status
 * @param {string} decisionId
 */
export function isReleased(status, decisionId) {
  return isCurrentDecision(status, decisionId) && isUnstayed(status) && isApplied(status) && isServed(status);
}
