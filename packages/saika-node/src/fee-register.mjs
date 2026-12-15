// SPDX-License-Identifier: MIT
// @ts-check
import { approvedAction, requireAppointment } from './authority-registry.mjs';
import { authorityPayloadDigest } from './procedure-validation.mjs';
import { resolveCaseFee } from './rule-manifest.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

export class FeeRegister {
  constructor(db, blobs, readOnly) {
    this.db = db;
    this.blobs = blobs;
    this.readOnly = readOnly;
    if (!readOnly)
      db.exec(`
      CREATE TABLE IF NOT EXISTS fee_movements(
        workspace TEXT NOT NULL, meet TEXT NOT NULL, case_id TEXT NOT NULL, id TEXT NOT NULL,
        currency TEXT NOT NULL, kind TEXT NOT NULL, minor_units TEXT NOT NULL, payload_digest TEXT NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)), source_command BLOB NOT NULL,
        PRIMARY KEY(workspace,id), FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS fees_by_case ON fee_movements(workspace,meet,case_id,id);
      CREATE INDEX IF NOT EXISTS fees_by_currency ON fee_movements(workspace,case_id,currency);
      CREATE TRIGGER IF NOT EXISTS preserve_fee_update BEFORE UPDATE ON fee_movements BEGIN SELECT RAISE(ABORT,'Immutable fee movement'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_fee_delete BEFORE DELETE ON fee_movements BEGIN SELECT RAISE(ABORT,'Immutable fee movement'); END;
    `);
    this.available = Boolean(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fee_movements'").get(),
    );
  }

  #filing(actor, caseId) {
    const row =
      actor.caseIds.includes(caseId) &&
      this.db
        .prepare('SELECT record FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?')
        .get(actor.workspaceId, actor.meetId, caseId);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    return JSON.parse(row.record);
  }

  get(actor, id) {
    const row =
      this.available &&
      this.db
        .prepare('SELECT record,case_id FROM fee_movements WHERE workspace=? AND meet=? AND id=?')
        .get(actor.workspaceId, actor.meetId, id);
    if (!row || !actor.caseIds.includes(row.case_id)) throw new ApiError(404, 'NOT_FOUND');
    return JSON.parse(row.record);
  }

  list(actor, after, limit, caseId = null) {
    if (caseId !== null) this.#filing(actor, caseId);
    if (!this.available) return [];
    return this.db
      .prepare(
        'SELECT id FROM fee_movements WHERE workspace=? AND meet=? AND case_id IN (SELECT value FROM json_each(?)) AND id>? ORDER BY id LIMIT ?',
      )
      .all(
        actor.workspaceId,
        actor.meetId,
        JSON.stringify(caseId === null ? actor.caseIds : [caseId]),
        after ?? '',
        limit,
      )
      .map((row) => row.id);
  }

  #checkAmount(workspace, { caseId, currency, kind, minorUnits }, fee) {
    const fixedAssessment = kind === 'LIABILITY' && fee.liabilityMinorUnits !== undefined;
    if (fixedAssessment && minorUnits !== fee.liabilityMinorUnits) throw new ApiError(409, 'FEE_LIABILITY_MISMATCH');
    if (kind === 'PAID' || (kind === 'LIABILITY' && !fixedAssessment)) return;
    const totals = { LIABILITY: 0n, PAID: 0n, REFUNDED: 0n, RETAINED: 0n, WAIVED_BY_VERIFIED_RULE: 0n };
    const rows = this.db.prepare(
      'SELECT kind,minor_units FROM fee_movements WHERE workspace=? AND case_id=? AND currency=?',
    );
    for (const row of rows.iterate(workspace, caseId, currency)) {
      if (fixedAssessment && row.kind === 'LIABILITY') throw new ApiError(409, 'FEE_LIABILITY_ALREADY_RECORDED');
      totals[row.kind] += BigInt(row.minor_units);
    }
    if (kind === 'LIABILITY') return;
    const available =
      kind === 'WAIVED_BY_VERIFIED_RULE'
        ? totals.LIABILITY - totals.PAID - totals.WAIVED_BY_VERIFIED_RULE
        : totals.PAID - totals.REFUNDED - totals.RETAINED;
    if (BigInt(minorUnits) > available) throw new ApiError(409, 'FEE_AMOUNT_EXCEEDS_AVAILABLE');
  }

  record(actor, { operation, targetId, payload }, bytes) {
    if (this.readOnly || actor.permission !== 'cashier') throw new ApiError(403, 'ACCESS_DENIED');
    const { workspaceId, meetId, principalId, personId, appointmentId, appointmentGeneration } = actor;
    const { caseId, movementId, kind, currency, minorUnits, policyId, receiptEvidence } = payload;
    const filing = this.#filing(actor, caseId);
    if (targetId !== caseId) throw new ApiError(422, 'COMMAND_TARGET_MISMATCH');
    const ref = resourceRef('fee-movements', movementId);
    const payloadDigest = authorityPayloadDigest(payload);
    const prior = this.db
      .prepare('SELECT case_id,payload_digest,record FROM fee_movements WHERE workspace=? AND id=?')
      .get(workspaceId, movementId);
    if (prior) {
      if (prior.case_id !== caseId) throw new ApiError(404, 'NOT_FOUND');
      const priorRecord = JSON.parse(prior.record);
      if (
        prior.payload_digest !== payloadDigest ||
        priorRecord.recordedByPrincipalId !== principalId ||
        priorRecord.recordedByPersonId !== personId
      )
        throw new ApiError(409, 'FEE_MOVEMENT_CONFLICT');
      return ref;
    }
    const now = Date.now();
    requireAppointment(this.db, actor, filing.scope, operation, now, 'CASHIER_MANDATE_REQUIRED');
    const pin = this.db
      .prepare('SELECT record FROM fee_movements WHERE workspace=? AND case_id=? AND currency=? LIMIT 1')
      .get(workspaceId, caseId, currency);
    const { manifest, fee, resolutionId } = resolveCaseFee(
      this.db,
      workspaceId,
      filing,
      currency,
      policyId,
      pin && JSON.parse(pin.record),
    );
    if (!receiptEvidence.length) throw new ApiError(422, 'FEE_EVIDENCE_REQUIRED');
    const evidence = [...receiptEvidence];
    const proof = {};
    const waiver = kind === 'WAIVED_BY_VERIFIED_RULE';
    if (waiver || (kind === 'LIABILITY' && fee.liabilityMinorUnits === undefined)) {
      if (waiver) {
        if (!fee.waiverRuleRefs.length) throw new ApiError(403, 'FEE_WAIVER_RULE_REQUIRED');
        proof.waiverRuleRefs = fee.waiverRuleRefs;
      }
      const approval = approvedAction(workspaceId, actor, operation, payloadDigest, now);
      proof[waiver ? 'waiverAuthorization' : 'assessmentAuthorization'] = {
        authorityId: approval.authorityId,
        verifiedByPersonId: approval.verifiedByPersonId,
        verificationMethod: approval.verificationMethod,
        evidenceRefs: approval.evidenceRefs,
        payloadDigest: approval.payloadDigest,
        validFrom: approval.validFrom,
        validUntil: approval.validUntil,
      };
      evidence.push(...approval.evidenceRefs);
    }
    for (const hash of new Set(evidence.map((item) => item.digest)))
      this.blobs.content(workspaceId, principalId, hash, filing.scope);
    this.#checkAmount(workspaceId, payload, fee);
    const record = validateRecord('FeeMovementRecord', {
      ...payload,
      recordedAt: new Date(now).toISOString(),
      recordedByPrincipalId: principalId,
      recordedByPersonId: personId,
      appointmentId,
      appointmentGeneration,
      manifestId: manifest.manifestId,
      manifestRevision: manifest.revision,
      manifestDigest: authorityPayloadDigest(manifest),
      procedureBundleDigest: manifest.procedureBundleDigest,
      ruleRefs: fee.ruleRefs,
      ...(resolutionId && { feeResolutionId: resolutionId }),
      ...proof,
    });
    this.db
      .prepare(
        'INSERT INTO fee_movements(workspace,meet,case_id,id,currency,kind,minor_units,payload_digest,record,source_command) VALUES(?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        workspaceId,
        meetId,
        caseId,
        movementId,
        currency,
        kind,
        minorUnits,
        payloadDigest,
        JSON.stringify(record),
        bytes,
      );
    return ref;
  }
}
