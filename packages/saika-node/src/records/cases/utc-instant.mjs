// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { utcMilliseconds } from '@sasakiuri/saika-protocol/v3/source-time';

import { utcInstantKey } from '../../procedure-validation.mjs';

export { utcInstantKey };

function submillisecondDigits(instant) {
  return (utcInstantKey(instant).split('.')[1] ?? '').slice(3);
}

/** First whole millisecond at or after a validated UTC instant. */
export function utcClockTick(instant) {
  return utcMilliseconds(instant) + (submillisecondDigits(instant) ? 1 : 0);
}

export function utcTermState({ validFrom, validUntil }, now) {
  if (now < utcClockTick(validFrom)) return 'SCHEDULED';
  return now < utcClockTick(validUntil) ? 'ACTIVE' : 'EXPIRED';
}

export function addUtcMilliseconds(instant, milliseconds) {
  const shifted = new Date(utcMilliseconds(instant) + milliseconds);
  // Extended ISO years cannot be filed as wire timestamps or ordered by utcInstantKey.
  const year = shifted.getUTCFullYear();
  if (!(year >= 0 && year <= 9999)) throw new RangeError('The UTC year must be between 0000 and 9999.');
  return shifted.toISOString().slice(0, -1) + submillisecondDigits(instant) + 'Z';
}

/** Compare a whole-millisecond margin without rounding either UTC instant. */
export function elapsedAtLeast(earlier, later, milliseconds = 0n) {
  if (typeof earlier !== 'string' || typeof later !== 'string') return false;
  const start = utcMilliseconds(earlier);
  const end = utcMilliseconds(later);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  const elapsed = BigInt(end) - BigInt(start);
  if (elapsed !== milliseconds) return elapsed > milliseconds;
  // Only whole-millisecond ties need the finer digits.
  return submillisecondDigits(earlier) <= submillisecondDigits(later);
}

export function fixedFilingTime(enteredAt, deadline) {
  if (deadline?.trigger !== 'FIXED_TIME' || deadline.boundary === 'OFFICIAL_REVIEW') return 'REVIEW_REQUIRED';
  const when = utcInstantKey(enteredAt),
    cutoff = utcInstantKey(deadline.fixedAt);
  return when < cutoff || (when === cutoff && deadline.boundary === 'INCLUSIVE') ? 'TIMELY' : 'LATE';
}
