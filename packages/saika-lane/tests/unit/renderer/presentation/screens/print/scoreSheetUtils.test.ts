// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { countShotValues, formatShotValue } from '@/renderer/presentation/screens/print/scoreSheetUtils';
import type { ScoreSheetShotDto } from '@/shared/ipc/contracts';

function shot(shotNumber: number, value: number, integerValue: number): ScoreSheetShotDto {
  return { shotNumber, value, integerValue, x: null, y: null };
}

describe('scoreSheetUtils', () => {
  describe('countShotValues', () => {
    it('returns all-zero counts for an empty array', () => {
      const result = countShotValues([]);
      expect(result).toHaveLength(11);
      expect(result.every((c) => c === 0)).toBe(true);
    });

    it('correctly counts 10s and 9s', () => {
      const shots = [shot(1, 105, 10), shot(2, 102, 10), shot(3, 98, 9)];
      const result = countShotValues(shots);
      expect(result[0]).toBe(2); // 10: 2 times
      expect(result[1]).toBe(1); // 9: 1 time
      expect(result[2]).toBe(0); // 8: 0 times
    });

    it('correctly counts 0s', () => {
      const shots = [shot(1, 0, 0)];
      const result = countShotValues(shots);
      expect(result[10]).toBe(1); // 0: index 10
    });

    it('ignores out-of-range values', () => {
      const shots = [shot(1, -10, -1), shot(2, 110, 11)];
      const result = countShotValues(shots);
      expect(result.every((c) => c === 0)).toBe(true);
    });

    it('handles mixed scores of all values', () => {
      const shots = Array.from({ length: 11 }, (_, i) => shot(i + 1, i * 10, i));
      const result = countShotValues(shots);
      // Each score appears once
      expect(result.every((c) => c === 1)).toBe(true);
    });
  });

  describe('formatShotValue', () => {
    it('formats the shot value with one decimal place', () => {
      expect(formatShotValue(shot(1, 105, 10))).toBe('10.5');
    });

    it('displays integer values with one decimal place', () => {
      expect(formatShotValue(shot(1, 90, 9))).toBe('9.0');
    });

    it('returns "-" for undefined', () => {
      expect(formatShotValue(undefined)).toBe('-');
    });

    it('correctly formats a score of 0', () => {
      expect(formatShotValue(shot(1, 0, 0))).toBe('0.0');
    });
  });
});
