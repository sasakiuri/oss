// SPDX-License-Identifier: MIT
// @ts-check
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { authorityPayloadDigest } from './procedure-validation.mjs';
import { ApiError, validateRecord } from './wire.mjs';

export const permissions = new Set([
  'publication-reader',
  'result-reviewer',
  'result-publisher',
  'candidate-preparer',
  'venue-result-submitter',
  'evidence-submitter',
  'case-clerk',
  'authority-registrar',
  'procedure-official',
  'meeting-recorder',
  'schedule-organizer',
  'report-official',
  'evidence-custodian',
  'meet-custodian',
  'cashier',
]);

// Enrollment and request authentication must bind the same person and assignment.
export function grantTerms(grant) {
  if (['result-reviewer', 'result-publisher'].includes(grant.permission)) {
    const terms = {
      scopeId: validateRecord('Id', grant.scopeId),
      scopeDigest: validateRecord('Digest', grant.scopeDigest),
      personId: validateRecord('Id', grant.personId),
    };
    if (
      grant.permission === 'result-publisher' ||
      grant.appointmentId !== undefined ||
      grant.appointmentGeneration !== undefined
    )
      Object.assign(terms, {
        appointmentId: validateRecord('Id', grant.appointmentId),
        appointmentGeneration: validateRecord('Counter', grant.appointmentGeneration),
      });
    return terms;
  }
  if (grant.permission === 'venue-result-submitter')
    return {
      scopeId: validateRecord('Id', grant.scopeId),
      scopeDigest: validateRecord('Digest', grant.scopeDigest),
      venueId: validateRecord('Id', grant.venueId),
      sourceEpoch: validateRecord('Id', grant.sourceEpoch),
      ...(grant.resultOwner !== undefined && { resultOwner: validateRecord('VenueResultOwner', grant.resultOwner) }),
      personId: validateRecord('Id', grant.personId),
      appointmentId: validateRecord('Id', grant.appointmentId),
      appointmentGeneration: validateRecord('Counter', grant.appointmentGeneration),
    };
  if (grant.permission === 'candidate-preparer') {
    const terms = {
      scopeId: validateRecord('Id', grant.scopeId),
      scopeDigest: validateRecord('Digest', grant.scopeDigest),
    };
    if (grant.prepareCandidates !== undefined && typeof grant.prepareCandidates !== 'boolean')
      throw new ApiError(403, 'INVALID_CANDIDATE_GRANT');
    if (grant.prepareCandidates)
      Object.assign(terms, {
        prepareCandidates: true,
        personId: grant.personId == null ? null : validateRecord('Id', grant.personId),
      });
    return terms;
  }
  if (grant.permission === 'case-clerk')
    return { personId: grant.personId == null ? null : validateRecord('Id', grant.personId) };
  if (
    [
      'report-official',
      'meeting-recorder',
      'schedule-organizer',
      'evidence-custodian',
      'meet-custodian',
      'cashier',
    ].includes(grant.permission)
  )
    return {
      personId: validateRecord('Id', grant.personId),
      appointmentId: validateRecord('Id', grant.appointmentId),
      appointmentGeneration: validateRecord('Counter', grant.appointmentGeneration),
      ...(['evidence-custodian', 'cashier'].includes(grant.permission)
        ? { caseIds: assignedCases(grant.caseIds) }
        : {}),
    };
  return officialGrantTerms(grant);
}

function assignedCases(caseIds) {
  if (!Array.isArray(caseIds) || !caseIds.length || caseIds.length > 256 || new Set(caseIds).size !== caseIds.length)
    throw new ApiError(403, 'INVALID_CASE_ASSIGNMENT');
  for (const id of caseIds) validateRecord('Id', id);
  return [...caseIds].sort();
}

export function officialGrantTerms(grant) {
  if (grant.permission !== 'procedure-official') return {};
  const { caseIds, personId } = grant;
  const terms = { personId: validateRecord('Id', personId), caseIds: assignedCases(caseIds) };
  for (const [field, error] of [
    ['referralOwner', 'INVALID_REFERRAL_OWNER_BINDING'],
    ['appealDispositionOwner', 'INVALID_APPEAL_DISPOSITION_OWNER_BINDING'],
    ['admissibilityOwner', 'INVALID_ADMISSIBILITY_OWNER_BINDING'],
    ['stayOwner', 'INVALID_STAY_OWNER_BINDING'],
    ['reconsiderationOwner', 'INVALID_RECONSIDERATION_OWNER_BINDING'],
    ['manualOutcomeOwner', 'INVALID_MANUAL_OWNER_BINDING'],
    ['exhibitionClockOwner', 'INVALID_EXHIBITION_CLOCK_OWNER'],
  ]) {
    const binding = grant[field];
    if (binding === undefined) continue;
    if (!binding || Object.keys(binding).length !== 2) throw new ApiError(403, error);
    terms[field] = { nodeId: validateRecord('Id', binding.nodeId), epoch: validateRecord('Id', binding.epoch) };
  }
  return terms;
}

export function resultGrantDigest(grant) {
  const { grantId, workspaceId, meetId, principalId, permission, certificateFingerprint256, validFrom, validUntil } =
    grant;
  return authorityPayloadDigest({
    grantId,
    workspaceId,
    meetId,
    principalId,
    permission,
    certificateFingerprint256,
    validFrom,
    validUntil,
    ...grantTerms(grant),
  });
}

// The operator binds the local account, client certificate and workspace during enrollment.
// Re-read grants on each request so revocation also applies to existing TLS connections.
export function identify(req, config) {
  const match = /^Bearer ([A-Za-z0-9._~-]{32,512})$/i.exec(req.headers.authorization ?? '');
  const peer = match && req.socket.authorized && req.socket.getPeerX509Certificate()?.fingerprint256;
  if (!peer) throw new ApiError(401, 'AUTHENTICATION_REQUIRED');
  const token = createHash('sha256').update(match[1]).digest();
  const grants = JSON.parse(readFileSync(config.grants, 'utf8'));
  const now = Date.now();
  const grant = grants.find(
    (item) =>
      !item.revokedAt &&
      item.workspaceId === config.workspaceId &&
      item.meetId === config.meetId &&
      item.certificateFingerprint256 === peer &&
      /^[a-f0-9]{64}$/.test(item.tokenSha256) &&
      timingSafeEqual(token, Buffer.from(item.tokenSha256, 'hex')) &&
      Date.parse(item.validFrom) <= now &&
      now < Date.parse(item.validUntil),
  );
  if (!grant || !grant.principalId || !permissions.has(grant.permission)) throw new ApiError(403, 'ACCESS_DENIED');
  const terms = grantTerms(grant);
  if (req.headers['if-saika-profile'] !== undefined && req.headers['if-saika-profile'] !== config.profileId)
    throw new ApiError(412, 'PROFILE_CHANGED');
  if (req.headers['if-saika-principal'] !== undefined && req.headers['if-saika-principal'] !== grant.principalId)
    throw new ApiError(412, 'PRINCIPAL_CHANGED');
  if (
    req.headers['if-saika-person'] !== undefined &&
    (![
      'procedure-official',
      'report-official',
      'meeting-recorder',
      'schedule-organizer',
      'evidence-custodian',
      'meet-custodian',
      'cashier',
      'venue-result-submitter',
      'candidate-preparer',
      'result-reviewer',
      'result-publisher',
    ].includes(grant.permission) ||
      req.headers['if-saika-person'] !== terms.personId)
  )
    throw new ApiError(412, 'PERSON_CHANGED');
  let approvals;
  return {
    ...terms,
    ...(['result-reviewer', 'result-publisher'].includes(grant.permission)
      ? { grantId: validateRecord('Id', grant.grantId), grantDigest: resultGrantDigest(grant) }
      : {}),
    get authorityApprovals() {
      return (approvals ??=
        [
          'authority-registrar',
          'evidence-custodian',
          'meet-custodian',
          'cashier',
          'procedure-official',
          'result-publisher',
        ].includes(grant.permission) && config.authorityApprovals
          ? JSON.parse(readFileSync(config.authorityApprovals, 'utf8'))
          : []);
    },
    principalId: grant.principalId,
    workspaceId: grant.workspaceId,
    meetId: grant.meetId,
    permission: grant.permission,
  };
}
