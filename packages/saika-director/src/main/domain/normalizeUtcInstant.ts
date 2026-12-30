// SPDX-License-Identifier: Apache-2.0
import { utcMilliseconds } from '@sasakiuri/saika-protocol/v3/source-time';
import { z } from 'zod';

const utcInstant = z.iso.datetime();

/** Shift by whole milliseconds, preserving finer digits and the four-digit UTC years accepted over IPC. */
export function normalizeUtcInstant(value: string, offsetMs = 0): string | null {
  if (!Number.isSafeInteger(offsetMs) || !utcInstant.safeParse(value).success) return null;
  const shifted = new Date(utcMilliseconds(value) + offsetMs);
  const year = shifted.getUTCFullYear();
  if (!(year >= 0 && year <= 9999)) return null;
  const milliseconds = shifted.toISOString();
  const fraction = value.split('.')[1];
  if (!fraction) return milliseconds;
  let end = fraction.length - 1; // Exclude the UTC designator.
  while (end > 3 && fraction[end - 1] === '0') end--;
  return end > 3 ? `${milliseconds.slice(0, -1)}${fraction.slice(3, end)}Z` : milliseconds;
}
