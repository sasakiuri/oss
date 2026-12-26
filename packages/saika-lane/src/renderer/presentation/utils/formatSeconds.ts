// SPDX-License-Identifier: Apache-2.0
/**
 * Formats seconds into MM:SS format.
 */
export function formatSeconds(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
