// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { hasTable, writeTransaction } from './ledger/ledger-transaction.mjs';
import {
  authorityPayloadDigest,
  containsScope,
  policyCitations,
  procedurePolicyGroups,
  utcInstantKey,
} from './procedure-validation.mjs';
import { checkDomesticAthleteReview } from './records/authority/athlete-appointment.mjs';
import { currentAuthorityRecord } from './records/authority/authority-records.mjs';
import { appointmentInTerm, delegationRecord, effectiveAppointment } from './records/authority/delegations.mjs';
import { resolveAdoptedPolicy, verifyManifest } from './rule-manifest.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

export { historicalMandate } from './records/authority/delegations.mjs';

/**
 * Each registration names its resource before the duplicate check. Only a new filing reads its supporting
 * documents and builds the next version.
 * @typedef {import('@sasakiuri/saika-protocol/v3').Command} Command
 * @typedef {ReturnType<typeof approvedAction>} Approval
 * @typedef {{ db: import('node:sqlite').DatabaseSync, blobs:any, workspace:string, principal:any,
 *   approval:Approval, now:number, row:any, id:string }} Registration
 * @typedef {{record:any,version:string,refs?:any[],documents?:string[]}} Filing
 */
/**
 * @template {Command['operation']} K
 * @typedef {Extract<Command,{operation:K}>} CommandFor
 */
/**
 * @template {Command['operation']} K
 * @typedef {{kind:string, id:(payload:CommandFor<K>['payload'],approval:Approval)=>string,
 *   file:(command:CommandFor<K>,context:Registration)=>Filing}} RegistrationSpec
 */

/** @satisfies {{ [K in Command['operation']]?: RegistrationSpec<K> }} */
export const authorityOperations = Object.freeze({
  ConfirmRuleManifest: {
    kind: 'rules',
    id: (payload) => payload.manifest.manifestId,
    file({ payload, targetId }, { db, blobs, workspace, principal, approval, now, row, id }) {
      const record = payload.manifest;
      const version = record.revision;
      if (
        id !== targetId ||
        payload.expectedManifestRevision !== (row?.current_version ?? '0') ||
        BigInt(version) !== BigInt(payload.expectedManifestRevision) + 1n
      )
        throw new ApiError(409, 'MANIFEST_VERSION_CONFLICT');
      verifyManifest(db, blobs, workspace, principal, record, approval, now, row && JSON.parse(row.record));
      return { record, version };
    },
  },
  RegisterAuthorityPolicy: {
    kind: 'authority-policies',
    id: (payload) => payload.policy.policyId,
    file({ payload }) {
      const record = payload.policy;
      if (record.activation !== 'UNVERIFIED') throw new ApiError(409, 'RULE_ACTIVATION_UNAVAILABLE');
      return {
        record,
        version: record.policyRevision,
        refs: evidence(payload.approvalEvidence),
        documents: record.ruleRefs.map((ref) => ref.documentDigest),
      };
    },
  },
  RegisterProcedureBundle: {
    kind: 'procedure-bundles',
    id: (payload) => payload.bundle.bundleId,
    file({ payload }) {
      const record = payload.bundle;
      return {
        record,
        version: record.revision,
        refs: evidence(payload.authorityEvidence),
        documents: draftBundle(record),
      };
    },
  },
  RegisterOfficialAppointment: {
    kind: 'appointments',
    id: (payload) => payload.appointment.appointmentId,
    file({ payload }, { db, blobs, workspace, principal, approval, now }) {
      const record = payload.appointment;
      if (record.appointingAuthorityId !== approval.authorityId)
        throw new ApiError(403, 'APPOINTING_AUTHORITY_MISMATCH');
      if (Object.hasOwn(record, 'endedAt') || Object.hasOwn(record, 'endReason'))
        throw new ApiError(422, 'INVALID_APPOINTMENT_REGISTRATION');
      if (approval.domesticAthleteReview)
        checkDomesticAthleteReview(db, blobs, workspace, principal, record, approval, now);
      return {
        record,
        version: record.generation,
        refs: evidence(record.instrumentRefs),
        documents: record.basis.map((ref) => ref.documentDigest),
      };
    },
  },
  EndOfficialAppointment: {
    kind: 'appointments',
    id: (payload) => payload.appointmentId,
    file({ payload }, { row }) {
      if (!row) throw new ApiError(404, 'NOT_FOUND');
      if (row.operation === 'EndOfficialAppointment') throw new ApiError(409, 'APPOINTMENT_ALREADY_ENDED');
      if (row.current_version !== payload.expectedGeneration) throw new ApiError(409, 'APPOINTMENT_GENERATION_STALE');
      if (!payload.reason.trim()) throw new ApiError(422, 'APPOINTMENT_END_REASON_REQUIRED');
      const version = String(BigInt(row.current_version) + 1n);
      const record = {
        ...JSON.parse(row.record),
        generation: version,
        endedAt: payload.effectiveAt,
        endReason: payload.reason,
      };
      return { record, version, refs: evidence(payload.evidenceRefs) };
    },
  },
  RecordDelegation: {
    kind: 'delegations',
    id: (_payload, approval) => approval.delegationTerms.delegationId,
    file(command, { row, db, workspace, principal, approval, now }) {
      if (row) throw new ApiError(409, 'DELEGATION_ALREADY_RECORDED');
      const record = delegationRecord(db, workspace, principal, command, approval, now);
      return {
        record,
        version: '1',
        refs: evidence(record.evidenceRefs),
        documents: record.ruleRefs.map((ref) => ref.documentDigest),
      };
    },
  },
});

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

/** Local approvals are read from the operator's file. Only a well-formed, current term can offer a command. */
export function approvalInTerm(pin, now) {
  if (pin.revokedAt) return false;
  const current = utcInstantKey(new Date(now).toISOString());
  try {
    const from = validateRecord('Timestamp', pin.validFrom);
    const until = validateRecord('Timestamp', pin.validUntil);
    return utcInstantKey(from) <= current && current < utcInstantKey(until);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'INVALID_RECORD') return false;
    throw error;
  }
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
      approvalInTerm(pin, now),
  );
  if (matches.length !== 1) throw new ApiError(403, 'LOCAL_APPROVAL_REQUIRED');
  const pin = matches[0];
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

// The mandate of a grant that pins an appointment and its generation (appointed grant terms): that appointment's
// current generation, with its delegated functions, must still be the pinned one, belong to the grant's person,
// include `operation` and be in its term. Procedure officials' grants name only the person; their mandate comes
// from any of the person's appointments under a policy's roles (records/procedures/procedure-mandates.mjs).
export function requireAppointment(
  db,
  { workspaceId, meetId, appointmentId, personId, appointmentGeneration },
  scope,
  operation,
  now,
  errorCode,
) {
  const recorded = currentAuthorityRecord(db, workspaceId, meetId, 'appointments', appointmentId);
  const mandate = recorded && effectiveAppointment(db, workspaceId, recorded, scope, now);
  if (
    !mandate ||
    mandate.personId !== personId ||
    mandate.generation !== appointmentGeneration ||
    !mandate.eligibleFunctions.includes(operation) ||
    !appointmentInTerm(mandate, scope, now)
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
  const policyDocuments = procedurePolicyGroups(bundle)
    .flat()
    .flatMap(policyCitations)
    .map((ref) => ref.documentDigest);
  return policyDocuments.concat(
    (bundle.feeConflictResolutions ?? []).flatMap((r) => [r.authorityRule.documentDigest, r.decisionEvidence.digest]),
  );
}

export class AuthorityRegistry {
  /**
   * @param {import('node:sqlite').DatabaseSync} db
   * @param {{ blobs?: any, readOnly?: boolean, clock?: () => number }} [options]
   */
  constructor(db, { blobs, readOnly = false, clock = Date.now } = {}) {
    this.db = db;
    this.blobs = blobs;
    this.readOnly = readOnly;
    this.clock = clock;
    this.available = hasTable(db, 'authority_registry');
  }

  apply(workspace, principal, command, rawBytes) {
    registrar(workspace, principal);
    if (this.readOnly) throw new ApiError(403, 'READ_ONLY_MODE');
    return writeTransaction(this.db, () => this.#apply(workspace, principal, command, rawBytes));
  }

  #apply(workspace, principal, command, rawBytes) {
    const { operation, payload } = command;
    if (!Object.hasOwn(authorityOperations, operation)) throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
    validateRecord(/** @type {any} */ (operation + 'Command'), command);
    if (command.workspaceId !== workspace) throw new ApiError(404, 'NOT_FOUND');
    const digest = authorityPayloadDigest(payload);
    const now = this.clock();
    const approval = approvedAction(workspace, principal, operation, digest, now, command.targetId);
    if (approval.domesticAthleteReview && command.targetId !== payload.appointment.appointmentId)
      throw new ApiError(422, 'APPOINTMENT_ID_MISMATCH');
    const registration = authorityOperations[operation];
    const { kind } = registration;
    const id = registration.id(payload, approval);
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
        !isDeepStrictEqual(
          JSON.parse(/** @type {string} */ (previous.approval)).domesticAthleteReview,
          approval.domesticAthleteReview,
        )
      )
        throw new ApiError(409, 'ATHLETE_REVIEW_ALREADY_RECORDED');
      if (
        operation === 'RecordDelegation' &&
        authorityPayloadDigest(JSON.parse(/** @type {string} */ (previous.approval)).delegationTerms) !==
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
    const filing = registration.file(command, {
      db: this.db,
      blobs: this.blobs,
      workspace,
      principal,
      approval,
      now,
      row,
      id,
    });
    const { record, version } = filing;
    const documents = new Set(filing.documents ?? []);
    refs.push(...(filing.refs ?? []));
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
    return /** @type {{ record: string, approval: string, recorded_at: string }} */ (row);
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
      .map((row) => /** @type {string} */ (row.id));
  }
}
