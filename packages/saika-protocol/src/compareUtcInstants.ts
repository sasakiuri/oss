// SPDX-License-Identifier: Apache-2.0
/** Compare validated UTC timestamps ending in Z, preserving all fractional digits accepted by MQTT. */
export function compareUtcInstants(left: string, right: string): number {
  const difference = Date.parse(left) - Date.parse(right);
  if (difference !== 0) return difference;

  // Date.parse drops the digits after milliseconds. Trailing zeros do not change the instant.
  const a = (left.split('.')[1] ?? '').slice(3, -1);
  const b = (right.split('.')[1] ?? '').slice(3, -1);
  const width = Math.max(a.length, b.length);
  const first = a.padEnd(width, '0');
  const second = b.padEnd(width, '0');
  return first === second ? 0 : first < second ? -1 : 1;
}
