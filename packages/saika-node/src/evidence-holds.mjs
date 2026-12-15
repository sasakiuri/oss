// SPDX-License-Identifier: MIT
// @ts-check
import { approvedAction, requireAppointment } from './authority-registry.mjs';
import { authorityPayloadDigest, containsScope } from './procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

const assigned = 'workspace=? AND meet=? AND case_id IN (SELECT value FROM json_each(?))';

export class EvidenceHolds {
  constructor(db, readOnly) {
    this.db = db;
    this.readOnly = readOnly;
    if (!readOnly)
      db.exec(`
      CREATE TABLE IF NOT EXISTS evidence_holds (
        workspace TEXT NOT NULL, meet TEXT NOT NULL, id TEXT NOT NULL, case_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision IN (1,2)), payload_digest TEXT NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)), source_command BLOB NOT NULL,
        approval TEXT CHECK(approval IS NULL OR json_valid(approval)),
        PRIMARY KEY(workspace,id,revision)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS holds_by_case ON evidence_holds(workspace,meet,case_id,id);
      CREATE TRIGGER IF NOT EXISTS preserve_hold_update BEFORE UPDATE ON evidence_holds
        BEGIN SELECT RAISE(ABORT,'Immutable evidence hold'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_hold_delete BEFORE DELETE ON evidence_holds
        BEGIN SELECT RAISE(ABORT,'Immutable evidence hold'); END;
      CREATE TABLE IF NOT EXISTS evidence_hold_items (
        workspace TEXT NOT NULL, hold_id TEXT NOT NULL, upload_id TEXT NOT NULL,
        PRIMARY KEY(workspace,hold_id,upload_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS holds_by_upload ON evidence_hold_items(workspace,upload_id,hold_id);
      CREATE VIEW IF NOT EXISTS active_evidence_hold_items AS
        SELECT i.workspace,i.upload_id,i.hold_id FROM evidence_hold_items i
        WHERE NOT EXISTS (SELECT 1 FROM evidence_holds r WHERE r.workspace=i.workspace AND r.id=i.hold_id AND r.revision=2);
    `);
    this.available = Boolean(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='evidence_holds' AND type='table'").get(),
    );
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
    if (
      caseId !== null &&
      (!caseIds.includes(caseId) ||
        !this.db
          .prepare('SELECT 1 FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?')
          .get(workspaceId, meetId, caseId))
    )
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
    const now = Date.now();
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
