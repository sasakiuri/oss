// SPDX-License-Identifier: MIT
// Input is validated UTC. Dropping trailing zeroes preserves fractional precision across comparisons.
export function utcInstantKey(value) {
  const utc = value.slice(0, -1).toUpperCase().replace(' ', 'T');
  const point = utc.indexOf('.');
  if (point < 0) return utc;
  let end = utc.length;
  while (utc[end - 1] === '0') end--;
  return utc.slice(0, end === point + 1 ? point : end);
}
