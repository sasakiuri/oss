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

export function fixedFilingTime(enteredAt, deadline) {
  if (deadline?.trigger !== 'FIXED_TIME' || deadline.boundary === 'OFFICIAL_REVIEW') return 'REVIEW_REQUIRED';
  const when = utcInstantKey(enteredAt),
    cutoff = utcInstantKey(deadline.fixedAt);
  return when < cutoff || (when === cutoff && deadline.boundary === 'INCLUSIVE') ? 'TIMELY' : 'LATE';
}
