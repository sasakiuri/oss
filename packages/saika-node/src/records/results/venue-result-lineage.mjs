// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { requireValue } from '../../wire.mjs';

/** @typedef {import('@sasakiuri/saika-protocol/v3').VenueSubmissionRecord} Edition */

/**
 * The sheet reader has already matched the source epoch to the submitter.
 * Check ownership and retired epochs only when needed, in the filing transaction.
 * @param {Pick<Edition, 'submissionId' | 'sourceRevision' | 'sourceEpoch' | 'ownerAttestation' | 'externalResult'> | undefined} head
 * @param {Pick<Edition, 'previousSubmissionId' | 'sourceEpoch' | 'sourceRevision'>} origin
 * @param {Edition['externalResult']} externalResult
 * @param {{canAttest: () => boolean | undefined, epochRecorded: () => boolean}} checks
 */
export function requireVenueLineage(head, origin, externalResult, checks) {
  requireValue(origin.previousSubmissionId === (head?.submissionId ?? null), 'VENUE_LINEAGE_CHANGED');
  const sameEpoch = head?.sourceEpoch === origin.sourceEpoch;
  if (sameEpoch) {
    requireValue(
      head.externalResult?.profileDigest === externalResult?.profileDigest,
      'EXTERNAL_RESULT_SOURCE_EPOCH_REQUIRED',
    );
    if (externalResult)
      requireValue(
        BigInt(externalResult.version) > BigInt(head.externalResult.version),
        'EXTERNAL_RESULT_VERSION_STALE',
      );
    requireValue(!head.ownerAttestation || checks.canAttest(), 'VENUE_OWNER_ATTESTATION_REQUIRED');
  }
  requireValue(
    BigInt(origin.sourceRevision) === (sameEpoch ? BigInt(head.sourceRevision) + 1n : 1n),
    'VENUE_LINEAGE_CHANGED',
  );
  if (!sameEpoch) requireValue(!checks.epochRecorded(), 'VENUE_EPOCH_RETIRED');
}
