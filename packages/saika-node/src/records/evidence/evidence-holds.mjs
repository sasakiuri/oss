// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { approvedAction, requireAppointment } from '../../authority-registry.mjs';
import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest, containsScope } from '../../procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';

const assigned = 'workspace=? AND meet=? AND case_id IN (SELECT value FROM json_each(?))';

export class EvidenceHolds {
  constructor(db, readOnly, clock = () => Date.now()) {
    this.db = db;
    this.readOnly = readOnly;
    this.clock = clock;
    this.available = hasTable(db, 'evidence_holds');
  }

  /** Checks a ledger read-only: each current hold's recorded evidence is exactly its indexed membership. */
  verifyMembership() {
    // The recorded hold names the evidence. The expiry worker uses the indexed membership.
    const difference = this.db
      .prepare(
        `
      WITH declared(workspace,hold_id,upload_id) AS (
        SELECT h.workspace,h.id,item.value FROM evidence_holds h, json_each(h.record,'$.evidenceIds') item
        WHERE h.revision=1 AND NOT EXISTS (
          SELECT 1 FROM evidence_holds r WHERE r.workspace=h.workspace AND r.id=h.id AND r.revision=2)
      ), indexed AS (SELECT workspace,hold_id,upload_id FROM active_evidence_hold_items),
      missing AS (SELECT * FROM declared EXCEPT SELECT * FROM indexed),
      unexpected AS (SELECT * FROM indexed EXCEPT SELECT * FROM declared)
      SELECT 1 FROM missing UNION ALL SELECT 1 FROM unexpected LIMIT 1`,
      )
      .get();
    if (difference) throw new Error('Evidence hold membership differs from the recorded hold');
  }

  retains(workspace, id) {
    return (
      this.available &&
      Boolean(
        this.db
          .prepare('SELECT 1 FROM active_evidence_hold_items WHERE workspace=? AND upload_id=? LIMIT 1')
          .get(workspace, id),
      )
    );
  }

  get({ workspaceId, meetId, caseIds }, id) {
    const row =
      this.available &&
      this.db
        .prepare(`SELECT record FROM evidence_holds WHERE ${assigned} AND id=? ORDER BY revision DESC LIMIT 1`)
        .get(workspaceId, meetId, JSON.stringify(caseIds), id);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    return JSON.parse(row.record);
  }

  list({ workspaceId, meetId, caseIds }, after, limit, caseId = null) {
    if (caseId !== null && (!caseIds.includes(caseId) || !filedReceipt(this.db, workspaceId, caseId, { meetId })))
      throw new ApiError(404, 'NOT_FOUND');
    if (!this.available) return [];
    return this.db
      .prepare(`SELECT DISTINCT id FROM evidence_holds WHERE ${assigned} AND id>? ORDER BY id LIMIT ?`)
      .all(workspaceId, meetId, JSON.stringify(caseId === null ? caseIds : [caseId]), after ?? '', limit)
      .map((row) => row.id);
  }

  apply(actor, { operation, payload, targetId }, bytes, blobs) {
    if (this.readOnly || actor.permission !== 'evidence-custodian') throw new ApiError(403, 'ACCESS_DENIED');
    const { workspaceId, meetId, personId, principalId, appointmentId, appointmentGeneration } = actor;
    const { holdId, reason } = payload;
    if (targetId !== holdId) throw new ApiError(422, 'HOLD_ID_MISMATCH');
    const placing = operation === 'HoldEvidence';
    const revision = placing ? 1 : 2;
    const digest = authorityPayloadDigest(payload);
    const prior = this.db
      .prepare(
        'SELECT meet,case_id,revision,record,payload_digest FROM evidence_holds WHERE workspace=? AND id=? ORDER BY revision DESC LIMIT 1',
      )
      .get(workspaceId, holdId);
    const caseId = prior?.case_id ?? payload.caseId;
    if (!actor.caseIds.includes(caseId) || (prior && prior.meet !== meetId)) throw new ApiError(404, 'NOT_FOUND');
    const ref = resourceRef('evidence-holds', holdId);
    if (prior && prior.revision === revision) {
      const previous = JSON.parse(prior.record);
      const sameActor = placing
        ? previous.placedByPersonId === personId && previous.placedByPrincipalId === principalId
        : previous.release.releasedByPersonId === personId && previous.release.releasedByPrincipalId === principalId;
      if (!sameActor || prior.payload_digest !== digest) throw new ApiError(409, 'HOLD_REVISION_CONFLICT');
      return ref;
    }
    if (!reason.trim()) throw new ApiError(422, 'HOLD_REASON_REQUIRED');
    if ((placing && prior) || (!placing && payload.expectedHoldRevision !== '1'))
      throw new ApiError(409, 'HOLD_REVISION_CONFLICT');
    const row = this.db
      .prepare(
        "SELECT json_extract(record,'$.scope') AS scope FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?",
      )
      .get(workspaceId, meetId, caseId);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    const scope = JSON.parse(row.scope);
    const now = this.clock();
    const timestamp = new Date(now).toISOString();
    requireAppointment(this.db, actor, scope, operation, now, 'CUSTODIAN_MANDATE_REQUIRED');
    let approval = null;
    let record;
    if (placing) {
      const ids = JSON.stringify(payload.evidenceIds);
      const uploads = this.db
        .prepare(
          'SELECT state,scope FROM blob_uploads WHERE workspace=? AND owner=? AND upload_id IN (SELECT value FROM json_each(?))',
        )
        .all(workspaceId, principalId, ids);
      if (
        uploads.length !== payload.evidenceIds.length ||
        uploads.some((upload) => !containsScope(JSON.parse(upload.scope), scope))
      )
        throw new ApiError(404, 'NOT_FOUND');
      if (uploads.some((upload) => upload.state === 'CANCELLED')) throw new ApiError(410, 'UPLOAD_EXPIRED');
      record = {
        ...payload,
        revision: '1',
        state: 'ACTIVE',
        placedAt: timestamp,
        placedByPersonId: personId,
        placedByPrincipalId: principalId,
        appointmentId,
        appointmentGeneration,
      };
      this.db
        .prepare('INSERT INTO evidence_hold_items (workspace,hold_id,upload_id) SELECT ?,?,value FROM json_each(?)')
        .run(workspaceId, holdId, ids);
    } else {
      approval = approvedAction(workspaceId, actor, operation, digest, now);
      if (approval.authorityDecisionId !== payload.authorityDecisionId)
        throw new ApiError(403, 'HOLD_DECISION_MISMATCH');
      for (const hash of new Set(
        [...approval.evidenceRefs, ...approval.clearanceEvidenceRefs].map((item) => item.digest),
      ))
        blobs.content(workspaceId, principalId, hash, scope);
      record = {
        ...JSON.parse(prior.record),
        revision: '2',
        state: 'RELEASED',
        release: {
          authorityDecisionId: approval.authorityDecisionId,
          reason,
          releasedAt: timestamp,
          releasedByPrincipalId: principalId,
          releasedByPersonId: personId,
          appointmentId,
          appointmentGeneration,
          authorityId: approval.authorityId,
          verifiedByPersonId: approval.verifiedByPersonId,
          decisionEvidenceRefs: approval.evidenceRefs,
          clearanceEvidenceRefs: approval.clearanceEvidenceRefs,
        },
      };
    }
    validateRecord('EvidenceHoldRecord', record);
    this.db
      .prepare(
        'INSERT INTO evidence_holds(workspace,meet,id,case_id,revision,payload_digest,record,source_command,approval) VALUES (?,?,?,?,?,?,?,?,?)',
      )
      .run(
        workspaceId,
        meetId,
        holdId,
        caseId,
        revision,
        digest,
        JSON.stringify(record),
        bytes,
        approval && JSON.stringify(approval),
      );
    return ref;
  }
}
