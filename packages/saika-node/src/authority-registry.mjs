// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { checkDomesticAthleteReview } from './athlete-appointment.mjs';
import { delegationRecord, effectiveAppointment } from './delegations.mjs';
import { authorityPayloadDigest } from './procedure-validation.mjs';
import { containsScope, resolveAdoptedPolicy, verifyManifest } from './rule-manifest.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

export { authorityPayloadDigest };
export { historicalMandate } from './delegations.mjs';

const operations = {
  ConfirmRuleManifest: 'rules',
  RegisterAuthorityPolicy: 'authority-policies',
  RegisterProcedureBundle: 'procedure-bundles',
  RegisterOfficialAppointment: 'appointments',
  EndOfficialAppointment: 'appointments',
  RecordDelegation: 'delegations',
};

function registrar(workspace, principal) {
  if (principal?.permission !== 'authority-registrar' || principal.workspaceId !== workspace)
    throw new ApiError(403, 'ACCESS_DENIED');
  validateRecord('Id', principal.principalId);
  validateRecord('Id', principal.meetId);
}

function evidence(refs) {
  if (!Array.isArray(refs) || !refs.length || refs.length > 64) throw new ApiError(403, 'AUTHORITY_EVIDENCE_REQUIRED');
  return refs.map((ref) => validateRecord('EvidenceRef', ref));
}

function validateResolutionDigests(values) {
  if (!Array.isArray(values) || values.length > 128 || new Set(values).size !== values.length)
    throw new ApiError(403, 'FEE_RESOLUTION_ATTESTATION_REQUIRED');
  return values.map((value) => validateRecord('Digest', value));
}

export function approvedAction(workspace, principal, operation, payloadDigest, now, targetId) {
  const matches = (Array.isArray(principal.authorityApprovals) ? principal.authorityApprovals : []).filter(
    (pin) =>
      pin &&
      pin.workspaceId === workspace &&
      pin.meetId === principal.meetId &&
      pin.principalId === principal.principalId &&
      pin.operation === operation &&
      pin.payloadDigest === payloadDigest &&
      (operation !== 'RecordDelegation' || pin.delegationTerms?.delegationId === targetId) &&
      !pin.revokedAt &&
      Date.parse(pin.validFrom) <= now &&
      now < Date.parse(pin.validUntil),
  );
  if (matches.length !== 1) throw new ApiError(403, 'LOCAL_APPROVAL_REQUIRED');
  const pin = matches[0];
  validateRecord('Timestamp', pin.validFrom);
  validateRecord('Timestamp', pin.validUntil);
  validateRecord('Id', pin.verifiedByPersonId);
  validateRecord('Id', pin.authorityId);
  if (
    typeof pin.verificationMethod !== 'string' ||
    !pin.verificationMethod.trim() ||
    pin.verificationMethod.length > 2000
  ) {
    throw new ApiError(403, 'LOCAL_VERIFICATION_REQUIRED');
  }
  // Retain the exact approved action and its provenance. Authentication material is never part of this record.
  const approval = {
    workspaceId: workspace,
    meetId: principal.meetId,
    principalId: principal.principalId,
    operation,
    payloadDigest,
    validFrom: pin.validFrom,
    validUntil: pin.validUntil,
    authorityId: pin.authorityId,
    verifiedByPersonId: pin.verifiedByPersonId,
    verificationMethod: pin.verificationMethod,
    evidenceRefs: evidence(pin.evidenceRefs),
  };
  if (operation === 'CloseMeet') {
    approval.archiveDigest = validateRecord('Digest', pin.archiveDigest);
    approval.fieldRegisterDigest = validateRecord('Digest', pin.fieldRegisterDigest);
  }
  if (operation === 'ConfirmReceiptCoverage') {
    approval.deskRegisterDigest = validateRecord('Digest', pin.deskRegisterDigest);
    if (!Array.isArray(pin.deskAttestations) || pin.deskAttestations.length > 256)
      throw new ApiError(403, 'DESK_ATTESTATION_REQUIRED');
    approval.deskAttestations = pin.deskAttestations.map((a) => validateRecord('ReceiptDeskAttestation', a));
  }
  if (operation === 'VerifyExternalDecision')
    approval.externalDecisionReview = validateRecord('ExternalDecisionReview', pin.externalDecisionReview);
  if (operation === 'RecordDelegation')
    approval.delegationTerms = validateRecord('DelegationTerms', pin.delegationTerms);
  if (operation === 'RegisterOfficialAppointment') {
    approval.qualificationEvidenceRefs = evidence(pin.qualificationEvidenceRefs);
    approval.compatibilityEvidenceRefs = evidence(pin.compatibilityEvidenceRefs);
    if (Object.hasOwn(pin, 'domesticAthleteReview'))
      approval.domesticAthleteReview = validateRecord('DomesticAthleteReview', pin.domesticAthleteReview);
  }
  if (operation === 'ReleaseEvidenceHold') {
    if (pin.proceedingsCleared !== true || pin.retentionCleared !== true)
      throw new ApiError(403, 'HOLD_CLEARANCE_REQUIRED');
    Object.assign(approval, {
      authorityDecisionId: validateRecord('Id', pin.authorityDecisionId),
      proceedingsCleared: true,
      retentionCleared: true,
      clearanceEvidenceRefs: evidence(pin.clearanceEvidenceRefs),
    });
  }
  if (['ConfirmRuleManifest', 'IssuePreliminaryResults', 'CertifyFinalResults'].includes(operation)) {
    if (
      !Array.isArray(pin.verifierAttestations) ||
      !pin.verifierAttestations.length ||
      pin.verifierAttestations.length > 32
    )
      throw new ApiError(403, 'VERIFIER_ATTESTATION_REQUIRED');
    approval.verifierAttestations = pin.verifierAttestations.map(
      ({ appointmentId, personId, generation, evidenceRefs, feeResolutionDigests, ruleChangeReview }) => ({
        appointmentId: validateRecord('Id', appointmentId),
        personId: validateRecord('Id', personId),
        generation: validateRecord('Counter', generation),
        evidenceRefs: evidence(evidenceRefs),
        ...(operation === 'ConfirmRuleManifest' &&
          ruleChangeReview !== undefined && {
            ruleChangeReview: validateRuleChangeReview(ruleChangeReview),
          }),
        ...(operation === 'ConfirmRuleManifest' &&
          feeResolutionDigests !== undefined && {
            feeResolutionDigests: validateResolutionDigests(feeResolutionDigests),
          }),
      }),
    );
  }
  return approval;
}

function validateRuleChangeReview(review) {
  if (!review || typeof review.impact !== 'string' || !review.impact.trim())
    throw new ApiError(403, 'RULE_CHANGE_REVIEW_REQUIRED');
  return {
    previousManifestDigest: validateRecord('Digest', review.previousManifestDigest),
    proposedManifestDigest: validateRecord('Digest', review.proposedManifestDigest),
    impact: validateRecord('Reason', review.impact),
    evidenceRef: validateRecord('EvidenceRef', review.evidenceRef),
  };
}

export function requireAppointment(
  db,
  { workspaceId, meetId, appointmentId, personId, appointmentGeneration },
  scope,
  operation,
  now,
  errorCode,
) {
  const row = db
    .prepare(
      "SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind='appointments' AND id=? ORDER BY version DESC LIMIT 1",
    )
    .get(workspaceId, meetId, appointmentId);
  const mandate = row && effectiveAppointment(db, workspaceId, JSON.parse(row.record), scope, now);
  if (
    !mandate ||
    mandate.personId !== personId ||
    mandate.generation !== appointmentGeneration ||
    !mandate.eligibleFunctions.includes(operation) ||
    !containsScope(mandate.scope, scope) ||
    Date.parse(mandate.validFrom) > now ||
    now >= Date.parse(mandate.validUntil) ||
    (mandate.endedAt && now >= Date.parse(mandate.endedAt))
  )
    throw new ApiError(403, errorCode);
  return mandate;
}

function nextVersion(previous, proposed) {
  if (previous !== undefined && BigInt(proposed) !== BigInt(previous) + 1n)
    throw new ApiError(409, 'REGISTRY_VERSION_CONFLICT');
  if (BigInt(proposed) > 9223372036854775807n) throw new ApiError(409, 'REVISION_EXHAUSTED');
}

function draftBundle(bundle) {
  if (bundle.activation !== 'UNVERIFIED') throw new ApiError(409, 'RULE_ACTIVATION_UNAVAILABLE');
  const { bundleDigest, ...contents } = bundle;
  if (authorityPayloadDigest(contents) !== bundleDigest) throw new ApiError(422, 'BUNDLE_DIGEST_MISMATCH');
  if (
    [...bundle.appealPolicies, ...(bundle.feePolicies ?? []), ...(bundle.reportPolicies ?? [])].some(
      (policy) => !containsScope(bundle.scope, policy.scope),
    )
  )
    throw new ApiError(403, 'SCOPE_DENIED');
  const policyDocuments = [
    ...bundle.noticePolicies,
    ...bundle.deadlinePolicies,
    ...bundle.publicationPolicies,
    ...bundle.appealPolicies,
    ...(bundle.feePolicies ?? []),
    ...(bundle.reportPolicies ?? []),
  ]
    .flatMap((policy) => [...(policy.ruleRefs ?? policy.finalityRuleRefs ?? []), ...(policy.waiverRuleRefs ?? [])])
    .map((ref) => ref.documentDigest);
  return policyDocuments.concat(
    (bundle.feeConflictResolutions ?? []).flatMap((r) => [r.authorityRule.documentDigest, r.decisionEvidence.digest]),
  );
}

export class AuthorityRegistry {
  constructor(db, { blobs, readOnly = false, clock = Date.now } = {}) {
    this.db = db;
    this.blobs = blobs;
    this.readOnly = readOnly;
    this.clock = clock;
    if (!readOnly) {
      db.exec(`CREATE TABLE IF NOT EXISTS authority_registry (
        workspace TEXT NOT NULL, meet TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version >= 0), authority TEXT NOT NULL, principal TEXT NOT NULL,
        operation TEXT NOT NULL, payload_digest TEXT NOT NULL, recorded_at TEXT NOT NULL,
        approval TEXT NOT NULL CHECK(json_valid(approval)), record TEXT NOT NULL CHECK(json_valid(record)), source_command BLOB NOT NULL,
        PRIMARY KEY(workspace,kind,id,version), UNIQUE(workspace,kind,id,payload_digest)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS authority_registry_reader ON authority_registry(workspace,meet,principal,kind,id);
      CREATE INDEX IF NOT EXISTS authority_delegated_appointment ON authority_registry(workspace,meet,json_extract(record,'$.delegateAppointmentId')) WHERE kind='delegations';
      CREATE TRIGGER IF NOT EXISTS preserve_registry_update BEFORE UPDATE ON authority_registry
        BEGIN SELECT RAISE(ABORT,'Immutable authority record'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_registry_delete BEFORE DELETE ON authority_registry
        BEGIN SELECT RAISE(ABORT,'Immutable authority record'); END;`);
    }
    this.available = Boolean(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='authority_registry'").get(),
    );
  }

  apply(workspace, principal, command, rawBytes) {
    registrar(workspace, principal);
    if (this.readOnly) throw new ApiError(403, 'READ_ONLY_MODE');
    if (this.db.isTransaction) return this.#apply(workspace, principal, command, rawBytes);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const ref = this.#apply(workspace, principal, command, rawBytes);
      this.db.exec('COMMIT');
      return ref;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  #apply(workspace, principal, command, rawBytes) {
    const { operation, payload } = command;
    if (!Object.hasOwn(operations, operation)) throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
    validateRecord(operation + 'Command', command);
    if (command.workspaceId !== workspace) throw new ApiError(404, 'NOT_FOUND');
    const digest = authorityPayloadDigest(payload);
    const now = this.clock();
    const approval = approvedAction(workspace, principal, operation, digest, now, command.targetId);
    if (approval.domesticAthleteReview && command.targetId !== payload.appointment.appointmentId)
      throw new ApiError(422, 'APPOINTMENT_ID_MISMATCH');
    const kind = operations[operation];
    const id =
      approval.delegationTerms?.delegationId ??
      payload.manifest?.manifestId ??
      payload.appointmentId ??
      payload.appointment?.appointmentId ??
      payload.policy?.policyId ??
      payload.bundle.bundleId;
    const row = this.db
      .prepare(
        `SELECT meet,authority,operation,record,CAST(version AS TEXT) AS current_version FROM authority_registry
      WHERE workspace=? AND kind=? AND id=? ORDER BY version DESC LIMIT 1`,
      )
      .get(workspace, kind, id);
    if (row && (row.meet !== principal.meetId || row.authority !== approval.authorityId))
      throw new ApiError(404, 'NOT_FOUND');
    const ref = resourceRef(kind, id);
    const previous = this.db
      .prepare(
        'SELECT principal,approval FROM authority_registry WHERE workspace=? AND kind=? AND id=? AND payload_digest=?',
      )
      .get(workspace, kind, id, digest);
    if (previous) {
      if (previous.principal !== principal.principalId) throw new ApiError(409, 'REGISTRATION_ALREADY_RECORDED');
      if (
        operation === 'RegisterOfficialAppointment' &&
        !isDeepStrictEqual(JSON.parse(previous.approval).domesticAthleteReview, approval.domesticAthleteReview)
      )
        throw new ApiError(409, 'ATHLETE_REVIEW_ALREADY_RECORDED');
      if (
        operation === 'RecordDelegation' &&
        authorityPayloadDigest(JSON.parse(previous.approval).delegationTerms) !==
          authorityPayloadDigest(approval.delegationTerms)
      )
        throw new ApiError(409, 'DELEGATION_ALREADY_RECORDED');
      return ref;
    }
    const refs = [
      ...approval.evidenceRefs,
      ...(approval.qualificationEvidenceRefs ?? []),
      ...(approval.compatibilityEvidenceRefs ?? []),
    ];
    let record;
    let version;
    const documents = new Set();
    if (operation === 'ConfirmRuleManifest') {
      record = payload.manifest;
      version = record.revision;
      if (
        id !== command.targetId ||
        payload.expectedManifestRevision !== (row?.current_version ?? '0') ||
        BigInt(version) !== BigInt(payload.expectedManifestRevision) + 1n
      )
        throw new ApiError(409, 'MANIFEST_VERSION_CONFLICT');
      verifyManifest(this.db, this.blobs, workspace, principal, record, approval, now, row && JSON.parse(row.record));
    } else if (operation === 'RecordDelegation') {
      if (row) throw new ApiError(409, 'DELEGATION_ALREADY_RECORDED');
      record = delegationRecord(this.db, workspace, principal, command, approval, now);
      version = '1';
      refs.push(...evidence(record.evidenceRefs));
      for (const basis of record.ruleRefs) documents.add(basis.documentDigest);
    } else if (operation === 'RegisterAuthorityPolicy') {
      record = payload.policy;
      version = record.policyRevision;
      if (record.activation !== 'UNVERIFIED') throw new ApiError(409, 'RULE_ACTIVATION_UNAVAILABLE');
      refs.push(...evidence(payload.approvalEvidence));
      for (const ref of record.ruleRefs) documents.add(ref.documentDigest);
    } else if (operation === 'RegisterProcedureBundle') {
      record = payload.bundle;
      version = record.revision;
      refs.push(...evidence(payload.authorityEvidence));
      for (const hash of draftBundle(record)) documents.add(hash);
    } else if (operation === 'RegisterOfficialAppointment') {
      record = payload.appointment;
      version = record.generation;
      if (record.appointingAuthorityId !== approval.authorityId)
        throw new ApiError(403, 'APPOINTING_AUTHORITY_MISMATCH');
      if (Object.hasOwn(record, 'endedAt') || Object.hasOwn(record, 'endReason'))
        throw new ApiError(422, 'INVALID_APPOINTMENT_REGISTRATION');
      if (approval.domesticAthleteReview)
        checkDomesticAthleteReview(this.db, this.blobs, workspace, principal, record, approval, now);
      refs.push(...evidence(record.instrumentRefs));
      for (const basis of record.basis) documents.add(basis.documentDigest);
    } else {
      if (!row) throw new ApiError(404, 'NOT_FOUND');
      if (row.operation === 'EndOfficialAppointment') throw new ApiError(409, 'APPOINTMENT_ALREADY_ENDED');
      if (row.current_version !== payload.expectedGeneration) throw new ApiError(409, 'APPOINTMENT_GENERATION_STALE');
      if (!payload.reason.trim()) throw new ApiError(422, 'APPOINTMENT_END_REASON_REQUIRED');
      version = String(BigInt(row.current_version) + 1n);
      record = {
        ...JSON.parse(row.record),
        generation: version,
        endedAt: payload.effectiveAt,
        endReason: payload.reason,
      };
      refs.push(...evidence(payload.evidenceRefs));
    }
    const scope = operation === 'RecordDelegation' ? record.terms.scope : record.scope;
    if (scope.meetId !== principal.meetId) throw new ApiError(403, 'SCOPE_DENIED');
    nextVersion(row?.current_version, version);
    for (const item of refs) documents.add(item.digest);
    for (const hash of documents) this.blobs.content(workspace, principal.principalId, hash, scope);
    this.db
      .prepare(
        `INSERT INTO authority_registry (workspace,meet,kind,id,version,authority,principal,operation,payload_digest,recorded_at,approval,record,source_command)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        workspace,
        principal.meetId,
        kind,
        id,
        BigInt(version),
        approval.authorityId,
        principal.principalId,
        operation,
        digest,
        new Date(now).toISOString(),
        JSON.stringify(approval),
        JSON.stringify(record),
        rawBytes,
      );
    return ref;
  }

  resolvePolicy(workspace, meet, policyId) {
    return resolveAdoptedPolicy(this.db, workspace, meet, policyId);
  }

  #revision(workspace, principal, kind, id, revision) {
    registrar(workspace, principal);
    if (revision !== undefined && !['authority-policies', 'rules', 'appointments', 'procedure-bundles'].includes(kind))
      throw new ApiError(400, 'UNEXPECTED_REVISION');
    const version = revision === undefined ? null : BigInt(validateRecord('Counter', revision));
    const row =
      this.available &&
      this.db
        .prepare(
          `SELECT record,approval,recorded_at FROM authority_registry r WHERE workspace=? AND meet=? AND kind=? AND id=? AND principal=?
          AND version=COALESCE(?,(SELECT MAX(h.version) FROM authority_registry h WHERE h.workspace=r.workspace AND h.kind=r.kind AND h.id=r.id))`,
        )
        .get(workspace, principal.meetId, kind, id, principal.principalId, version);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    return row;
  }

  get(workspace, principal, kind, id, revision) {
    return JSON.parse(this.#revision(workspace, principal, kind, id, revision).record);
  }

  athleteReview(workspace, principal, id, revision) {
    const row = this.#revision(workspace, principal, 'appointments', id, revision);
    const approval = JSON.parse(row.approval);
    if (!approval.domesticAthleteReview) throw new ApiError(404, 'NOT_FOUND');
    const appointment = JSON.parse(row.record);
    return validateRecord('DomesticAthleteReviewRecord', {
      appointmentId: id,
      generation: appointment.generation,
      personId: appointment.personId,
      dutyScope: appointment.scope,
      review: approval.domesticAthleteReview,
      authorityId: approval.authorityId,
      verifiedByPersonId: approval.verifiedByPersonId,
      recordedByPrincipalId: approval.principalId,
      recordedAt: row.recorded_at,
    });
  }

  list(workspace, principal, kind, after, limit) {
    registrar(workspace, principal);
    if (!this.available) return [];
    return this.db
      .prepare(
        `SELECT id FROM authority_registry r WHERE workspace=? AND meet=? AND principal=? AND kind=? AND id>?
        AND NOT EXISTS(SELECT 1 FROM authority_registry h WHERE h.workspace=r.workspace AND h.kind=r.kind AND h.id=r.id AND h.version>r.version)
        ORDER BY id LIMIT ?`,
      )
      .all(workspace, principal.meetId, principal.principalId, kind, after ?? '', limit)
      .map((row) => row.id);
  }
}
