// SPDX-License-Identifier: Apache-2.0
// @ts-check

/**
 * A reservation keeps the venue snapshot digest and computes a second digest over the complete input.
 * @typedef {import('@sasakiuri/saika-protocol/v3').CandidateVenueSources} VenueSources
 * @typedef {Omit<VenueSources, 'cutDigest'> & {
 *   venueCutDigest: VenueSources['cutDigest'],
 *   caseReview: import('@sasakiuri/saika-protocol/v3').CandidateInputRevision['caseReview'],
 *   qualification?: ReturnType<typeof import('../../qualification-standings.mjs').qualificationPolicy>,
 *   publicationOwner?: { nodeId: string, ownerEpoch: string, profileId: string }
 * }} CandidateInput
 * @typedef {CandidateInput & Pick<VenueSources, 'cutDigest'>} ReservedCut
 */

/**
 * Decode the stored input without changing the order of the caller's evidence and digest checks.
 * @param {string} json
 * @returns {ReservedCut}
 */
export function parseReservedCut(json) {
  return JSON.parse(json);
}
