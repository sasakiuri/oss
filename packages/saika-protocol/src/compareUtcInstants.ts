// SPDX-License-Identifier: Apache-2.0
import { utcMilliseconds } from './v3/source-time';

/** Compare validated UTC timestamps ending in Z, preserving all fractional digits accepted by MQTT. */
export function compareUtcInstants(left: string, right: string): number {
  const difference = utcMilliseconds(left) - utcMilliseconds(right);
  if (difference !== 0) return difference;

  // Compare the remaining digits. Trailing zeros do not change the instant.
  const a = (left.split('.')[1] ?? '').slice(3, -1);
  const b = (right.split('.')[1] ?? '').slice(3, -1);
  const width = Math.max(a.length, b.length);
  const first = a.padEnd(width, '0');
  const second = b.padEnd(width, '0');
  return first === second ? 0 : first < second ? -1 : 1;
}
