// SPDX-License-Identifier: Apache-2.0
import type { ScoreSheetShotDto } from '@/shared/ipc/contracts';

/**
 * Count occurrences of scores 10 through 0 in descending order (10,9,...,0)
 * @returns Array of length 11 (index 0 = 10 points, index 10 = 0 points)
 */
export function countShotValues(shots: readonly ScoreSheetShotDto[]): number[] {
  const counts: number[] = Array.from({ length: 11 }, () => 0);
  for (const shot of shots) {
    const idx = 10 - shot.integerValue;
    if (idx >= 0 && idx <= 10 && counts[idx] !== undefined) {
      counts[idx]++;
    }
  }
  return counts;
}

/**
 * Format the shot score to 1 decimal place. Returns '-' if undefined
 */
export function formatShotValue(shot: ScoreSheetShotDto | undefined): string {
  if (!shot) return '-';
  return (shot.value / 10).toFixed(1);
}
