// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Role-specific assignments are used for both enrollment and request authentication.
// Preserve the order of validation when several fields of a grant are invalid.
import { effectOwnerBindings } from '../records/authority/effect-owners.mjs';
import { ApiError, validateRecord } from '../wire.mjs';

function assignedCases(caseIds) {
  if (!Array.isArray(caseIds) || !caseIds.length || caseIds.length > 256 || new Set(caseIds).size !== caseIds.length)
    throw new ApiError(403, 'INVALID_CASE_ASSIGNMENT');
  for (const id of caseIds) validateRecord('Id', id);
  return [...caseIds].sort();
}

function scopeTerms(grant) {
  return {
    scopeId: validateRecord('Id', grant.scopeId),
    scopeDigest: validateRecord('Digest', grant.scopeDigest),
  };
}

function appointmentTerms(grant) {
  return {
    appointmentId: validateRecord('Id', grant.appointmentId),
    appointmentGeneration: validateRecord('Counter', grant.appointmentGeneration),
  };
}

function optionalPersonId(grant) {
  return grant.personId == null ? null : validateRecord('Id', grant.personId);
}

export const noTerms = () => ({});

export function resultOfficialTerms(grant) {
  const terms = { ...scopeTerms(grant), personId: validateRecord('Id', grant.personId) };
  if (
    grant.permission === 'result-publisher' ||
    grant.appointmentId !== undefined ||
    grant.appointmentGeneration !== undefined
  )
    return { ...terms, ...appointmentTerms(grant) };
  return terms;
}

export function venueSubmitterTerms(grant) {
  return {
    ...scopeTerms(grant),
    venueId: validateRecord('Id', grant.venueId),
    sourceEpoch: validateRecord('Id', grant.sourceEpoch),
    ...(grant.resultOwner !== undefined && { resultOwner: validateRecord('VenueResultOwner', grant.resultOwner) }),
    ...appointedTerms(grant),
  };
}

export function candidatePreparerTerms(grant) {
  const scope = scopeTerms(grant);
  if (grant.prepareCandidates !== undefined && typeof grant.prepareCandidates !== 'boolean')
    throw new ApiError(403, 'INVALID_CANDIDATE_GRANT');
  if (!grant.prepareCandidates) return scope;
  return { ...scope, prepareCandidates: true, personId: optionalPersonId(grant) };
}

export function clerkTerms(grant) {
  return { personId: optionalPersonId(grant) };
}

export function appointedTerms(grant) {
  return { personId: validateRecord('Id', grant.personId), ...appointmentTerms(grant) };
}

export function appointedCaseTerms(grant) {
  return { ...appointedTerms(grant), caseIds: assignedCases(grant.caseIds) };
}

/** A procedure official is assigned cases and may carry one owner binding per owned decision effect. */
export function officialGrantTerms(grant) {
  const { caseIds, personId } = grant;
  const terms = { personId: validateRecord('Id', personId), caseIds: assignedCases(caseIds) };
  for (const { field, invalidCode } of Object.values(effectOwnerBindings)) {
    const binding = grant[field];
    if (binding === undefined) continue;
    if (!binding || Object.keys(binding).length !== 2) throw new ApiError(403, invalidCode);
    terms[field] = { nodeId: validateRecord('Id', binding.nodeId), epoch: validateRecord('Id', binding.epoch) };
  }
  return terms;
}
