// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Input is validated UTC. Dropping trailing zeroes preserves fractional precision across comparisons.
export function utcInstantKey(value) {
  const utc = value.slice(0, -1).toUpperCase().replace(' ', 'T');
  const point = utc.indexOf('.');
  if (point < 0) return utc;
  let end = utc.length;
  while (utc[end - 1] === '0') end--;
  return utc.slice(0, end === point + 1 ? point : end);
}

/** Compare a whole-millisecond margin without rounding either UTC instant. */
export function elapsedAtLeast(earlier, later, milliseconds = 0n) {
  const start = Date.parse(earlier);
  const end = Date.parse(later);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  const elapsed = BigInt(end) - BigInt(start);
  if (elapsed !== milliseconds) return elapsed > milliseconds;
  // Date.parse truncates after the third fractional digit. Only ties need the rest.
  const remainder = (instant) => (utcInstantKey(instant).split('.')[1] ?? '').slice(3);
  return remainder(earlier) <= remainder(later);
}

export function fixedFilingTime(enteredAt, deadline) {
  if (deadline?.trigger !== 'FIXED_TIME' || deadline.boundary === 'OFFICIAL_REVIEW') return 'REVIEW_REQUIRED';
  const when = utcInstantKey(enteredAt),
    cutoff = utcInstantKey(deadline.fixedAt);
  return when < cutoff || (when === cutoff && deadline.boundary === 'INCLUSIVE') ? 'TIMELY' : 'LATE';
}
