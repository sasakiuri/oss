// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Each route decides when to parse its query relative to access and path checks.
import { ApiError, validateRecord } from '../wire.mjs';

/**
 * @param {URLSearchParams} query
 * @param {string} scopeId
 */
export function candidateQuery(query, scopeId) {
  if (query.size !== 2 || !query.has('purpose') || !query.has('caseCoverageId'))
    throw new ApiError(400, 'INVALID_CANDIDATE_SOURCE_QUERY');
  return {
    scopeId: validateRecord('Id', scopeId),
    purpose: validateRecord('PublicationPurpose', query.get('purpose')),
    coverageId: validateRecord('Id', query.get('caseCoverageId')),
  };
}

/** @param {URLSearchParams} query */
export function expectedCoverageId(query) {
  const values = query.getAll('caseCoverageId');
  if (values.length > 1 || [...query.keys()].some((key) => key !== 'caseCoverageId'))
    throw new ApiError(400, 'INVALID_COVERAGE_QUERY');
  return values.length ? validateRecord('Id', values[0]) : undefined;
}

/** @param {URLSearchParams} query */
export function reportScope(query) {
  if (!query.has('scope')) return undefined;
  let scope;
  try {
    scope = JSON.parse(query.get('scope'));
  } catch {
    throw new ApiError(400, 'INVALID_SCOPE');
  }
  return validateRecord('Scope', scope);
}

/** @param {URLSearchParams} query */
export function recordingIntervalQuery(query) {
  if (!query.size) return undefined;
  if (query.size !== 2 || !query.has('until') || !query.has('maxDriftMs'))
    throw new ApiError(400, 'INVALID_RECEIPT_CLOCK_QUERY');
  const until = validateRecord('Id', query.get('until'));
  const drift = validateRecord('Counter', query.get('maxDriftMs'));
  return { until, drift };
}

/**
 * @param {URLSearchParams} query
 * @param {boolean | undefined} caseFilter
 */
export function resourcePageQuery(query, caseFilter) {
  if (query.has('deskActions')) throw new ApiError(400, 'INVALID_CASE_DESK_QUERY');
  if (query.get('revision') !== null) throw new ApiError(400, 'INVALID_REVISION');
  const rawLimit = query.get('limit') ?? '64';
  if (!/^([1-9]\d{0,2})$/.test(rawLimit) || Number(rawLimit) > 128) throw new ApiError(400, 'INVALID_LIMIT');
  const after = query.get('after');
  if (after !== null) validateRecord('Id', after);
  const limit = Number(rawLimit);
  const caseId = query.get('caseId');
  if (caseId !== null && !caseFilter) throw new ApiError(400, 'INVALID_CASE_FILTER');
  if (caseId !== null) validateRecord('Id', caseId);
  return { after, limit, caseId };
}
