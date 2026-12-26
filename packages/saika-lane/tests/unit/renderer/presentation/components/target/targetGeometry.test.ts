// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_TARGET_SCORING_PROFILE_BY_DISCIPLINE } from '@sasakiuri/saika-rules';
import { describe, expect, it } from 'vitest';

import { resolveTargetGeometry } from '@/renderer/presentation/components/target/targetGeometry';
import type { Discipline } from '@/shared/ipc/contracts';

const DISCIPLINES = Object.keys(DEFAULT_TARGET_SCORING_PROFILE_BY_DISCIPLINE) as Discipline[];

function ringRadii(discipline: Discipline): Readonly<Record<number, number>> {
  return resolveTargetGeometry({ discipline }).ringRadii;
}

describe('resolveTargetGeometry', () => {
  describe('default ring radii', () => {
    it('data exists for all 6 disciplines', () => {
      expect(ringRadii('AIR_RIFLE_10M')).toBeDefined();
      expect(ringRadii('AIR_PISTOL_10M')).toBeDefined();
      expect(ringRadii('BEAM_RIFLE_10M')).toBeDefined();
      expect(ringRadii('BEAM_PISTOL_10M')).toEqual(ringRadii('AIR_PISTOL_10M'));
      expect(ringRadii('RIFLE_50M')).toBeDefined();
      expect(ringRadii('PISTOL_25M')).toBeDefined();
    });

    it('each discipline has data for scores 10 through 1', () => {
      for (const discipline of DISCIPLINES) {
        const radii = ringRadii(discipline);
        for (let score = 1; score <= 10; score++) {
          expect(radii[score]).toBeDefined();
          expect(radii[score]).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('ring radii', () => {
    it('returns radii data for a valid discipline', () => {
      const radii = ringRadii('AIR_RIFLE_10M');
      expect(radii).toBeDefined();
      expect(radii[10]).toBe(0.25);
    });

    it('uses the precision target as the 25m default', () => {
      const radii = ringRadii('PISTOL_25M');
      expect(radii[10]).toBe(25);
      expect(radii[9]).toBe(50);
      expect(radii[1]).toBe(250);
    });

    it('can select the 25m rapid-fire target independently', () => {
      const radii = resolveTargetGeometry({
        discipline: 'PISTOL_25M',
        targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
      }).ringRadii;
      expect(radii).toEqual({ 10: 50, 9: 90, 8: 130, 7: 170, 6: 210, 5: 250 });
    });

    it('throws an error for an unknown discipline', () => {
      expect(() => resolveTargetGeometry({ discipline: 'UNKNOWN' as unknown as Discipline })).toThrow(
        'Unknown discipline: UNKNOWN',
      );
    });
  });

  describe('scoring gauge', () => {
    it.each([
      ['BEAM_RIFLE_10M', 3.0],
      ['BEAM_PISTOL_10M', 2.25],
      ['AIR_RIFLE_10M', 2.25],
      ['AIR_PISTOL_10M', 2.25],
      ['RIFLE_50M', 2.8],
      ['RIFLE_300M', 4.0],
      ['PISTOL_50M', 2.8],
      ['PISTOL_25M', 2.8],
    ] as const)('uses the default gauge of the %s default face', (discipline, radiusMm) => {
      expect(resolveTargetGeometry({ discipline }).gaugeRadiusMm).toBe(radiusMm);
    });

    it('uses an event-selected gauge', () => {
      expect(
        resolveTargetGeometry({ discipline: 'PISTOL_25M', scoringGaugeProfileId: 'ISSF_CENTER_FIRE_9_65_2026' })
          .gaugeRadiusMm,
      ).toBe(4.825);
    });

    it('keeps the default gauge of the discipline default face when a stage selects another face', () => {
      // The 50m pistol face defaults to the 5.60 mm gauge; the 10m air pistol default face uses 4.50 mm.
      expect(
        resolveTargetGeometry({ discipline: 'AIR_PISTOL_10M', targetProfileId: 'ISSF_PISTOL_50M_2026' }).gaugeRadiusMm,
      ).toBe(2.25);
    });
  });

  describe('initial zoom', () => {
    it.each([
      ['AIR_RIFLE_10M', 3.0],
      ['AIR_PISTOL_10M', 3.0],
      ['RIFLE_50M', 2.0],
      ['RIFLE_300M', 1.0],
      ['PISTOL_50M', 1.5],
      ['PISTOL_25M', 1.5],
      ['BEAM_RIFLE_10M', 5.0],
      ['BEAM_PISTOL_10M', 3.0],
    ] as const)('%s starts at zoom %s', (discipline, zoom) => {
      expect(resolveTargetGeometry({ discipline }).initialZoom).toBe(zoom);
    });

    it('does not depend on a stage-selected face', () => {
      expect(
        resolveTargetGeometry({ discipline: 'PISTOL_25M', targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026' })
          .initialZoom,
      ).toBe(1.5);
    });
  });
});
