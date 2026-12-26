// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash, createPublicKey } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { canonicalWireValue, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { ApiError, validateRecord } from '../../wire.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';
import { wireDocumentBytes } from '../evidence/blob-store.mjs';
import { decodeSignature, verifySignature } from '../evidence/signed-statement.mjs';

function digest(bytes) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

// The venue signs its booking and return originals. The event's adopted policy pins the venue's public key.
function signedOriginal(file, ref, type, keyDigest) {
  const bytes = wireDocumentBytes(file);
  if (!bytes) return null;
  if (digest(bytes) !== ref.digest) throw new ApiError(409, 'OFFICE_HALL_ORIGINAL_DIGEST_MISMATCH');
  try {
    /** @type {any} The original is checked field by field below. */
    const { value, publicKey, signature } = parseWireJson(bytes);
    const der = Buffer.from(publicKey, 'base64url'),
      raw = decodeSignature(signature, 'base64url', 'exact');
    if (der.toString('base64url') !== publicKey || !raw || digest(der) !== keyDigest) return null;
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519' || !verifySignature(canonicalWireValue(value), key, raw)) return null;
    return validateRecord(type, value);
  } catch {
    return null;
  }
}

export function checkOfficeHallBookings(blobs, actor, current, proposal, policy, external) {
  const rule = policy.officeHallReturnRule;
  const duties = proposal.effects.filter((effect) => effect.payload.officeHallReturn);
  if (!rule && !duties.length) return;
  if (
    !rule ||
    !duties.length ||
    external ||
    current.caseKind !== 'SCHEDULE_VARIATION' ||
    !proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, rule.ruleRef))
  )
    throw new ApiError(409, 'OFFICE_HALL_RETURN_RULE_REQUIRED');

  const bookings = new Map();
  for (const effect of duties) {
    const { bookingDigest, resourceId } = effect.payload.officeHallReturn;
    const matches = (ref) => ref.kind === 'DOCUMENT' && ref.digest === bookingDigest;
    const ref = current.evidenceRefs.find(matches);
    if (
      effect.kind !== 'MANUAL_OUTCOME_ONLY' ||
      effect.target.targetKind !== 'PROCEDURE' ||
      effect.target.targetId !== current.caseId ||
      !ref ||
      !effect.payload.evidenceRefs.some(matches)
    )
      throw new ApiError(409, 'OFFICE_HALL_BOOKING_REQUIRED');
    if (!bookings.has(bookingDigest)) {
      const file = blobs.content(actor.workspaceId, actor.principalId, ref.digest, current.scope);
      const booking = signedOriginal(file, ref, 'OfficeHallBooking', rule.custodianKeyDigest);
      if (!booking || booking.workspaceId !== actor.workspaceId || booking.meetId !== actor.meetId)
        throw new ApiError(409, 'OFFICE_HALL_BOOKING_REQUIRED');
      bookings.set(bookingDigest, new Set(booking.resourceIds));
    }
    if (!bookings.get(bookingDigest).delete(resourceId)) throw new ApiError(409, 'OFFICE_HALL_BOOKING_MISMATCH');
  }
  if ([...bookings.values()].some((remaining) => remaining.size))
    throw new ApiError(409, 'OFFICE_HALL_BOOKING_INCOMPLETE');
}

export function hallReleaseOrder(workspaceId, decision, effect) {
  return validateRecord('OfficeHallReleaseOrder', {
    kind: 'RELEASE_OFFICE_HALL',
    workspaceId,
    meetId: decision.proposal.scope.meetId,
    decisionId: decision.decisionId,
    decisionRevision: decision.decisionRevision,
    effectId: effect.effectId,
    ...effect.payload.officeHallReturn,
  });
}

export function checkOfficeHallRelease(workspaceId, decision, effect, rule, receipt, readEvidence) {
  const expected = hallReleaseOrder(workspaceId, decision, effect);
  const issued = utcInstantKey(decision.issuedAt.recordedAt),
    observed = utcInstantKey(receipt.manualReconciliation.observedAt);
  for (const ref of receipt.evidenceRefs) {
    if (ref.kind !== 'DOCUMENT') continue;
    const fact = signedOriginal(readEvidence(ref), ref, 'OfficeHallReleased', rule.custodianKeyDigest);
    if (
      fact &&
      isDeepStrictEqual(fact.order, expected) &&
      Number.isFinite(Date.parse(fact.releasedAt)) &&
      issued <= utcInstantKey(fact.releasedAt) &&
      utcInstantKey(fact.releasedAt) <= observed
    )
      return;
  }
  throw new ApiError(422, 'OFFICE_HALL_RELEASE_RECEIPT_REQUIRED');
}
