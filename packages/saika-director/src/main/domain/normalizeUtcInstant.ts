// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

const utcInstant = z.iso.datetime();

/** Keep the standard millisecond representation plus any significant finer digits accepted over IPC. */
export function normalizeUtcInstant(value: string): string | null {
  if (!utcInstant.safeParse(value).success) return null;
  const milliseconds = new Date(value).toISOString();
  const fraction = value.split('.')[1];
  if (!fraction) return milliseconds;
  let end = fraction.length - 1; // Exclude the UTC designator.
  while (end > 3 && fraction[end - 1] === '0') end--;
  return end > 3 ? `${milliseconds.slice(0, -1)}${fraction.slice(3, end)}Z` : milliseconds;
}
