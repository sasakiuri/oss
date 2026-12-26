// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { resolveTargetGeometry, type TargetGeometry } from '@/renderer/presentation/components/target/targetGeometry';
import { ZOOM_LIMITS } from '@/renderer/presentation/utils/zoomConstants';
import { calculateFixedZoom } from '@/renderer/presentation/utils/zoomFixed';
import type { Discipline } from '@/shared/ipc/contracts';

/** The discipline's geometry with the given ring radii. */
function geometry(discipline: Discipline, ringRadii: Record<number, number>): TargetGeometry {
  return { ...resolveTargetGeometry({ discipline }), ringRadii };
}

const standardRadii = {
  1: 45.0,
  4: 30.0,
  6: 20.0,
  8: 10.0,
  10: 0.5,
};

describe('calculateFixedZoom', () => {
  it('returns 0 for AUTO mode', () => {
    expect(calculateFixedZoom('AUTO', geometry('AIR_RIFLE_10M', standardRadii))).toBe(0);
  });

  it.each([
    // 400 / (ring radius * 1.1) / 5
    ['RING_8', 7.27],
    ['RING_6', 3.64],
    ['RING_4', 2.42],
  ] as const)('fits the ring of %s mode to the canvas', (mode, zoom) => {
    expect(calculateFixedZoom(mode, geometry('AIR_RIFLE_10M', standardRadii))).toBeCloseTo(zoom, 1);
  });

  it('canvasRadius parameter affects the zoom factor', () => {
    // FULL mode (score 1 = 45mm) is less likely to be clamped
    const zoom200 = calculateFixedZoom('FULL', geometry('AIR_RIFLE_10M', standardRadii), 200);
    const zoom400 = calculateFixedZoom('FULL', geometry('AIR_RIFLE_10M', standardRadii), 400);
    // When canvasRadius is doubled, zoom is also doubled
    expect(zoom400).toBeCloseTo(zoom200 * 2, 1);
  });

  it('uses default 400 when canvasRadius is omitted', () => {
    const withDefault = calculateFixedZoom('RING_6', geometry('AIR_RIFLE_10M', standardRadii));
    const withExplicit = calculateFixedZoom('RING_6', geometry('AIR_RIFLE_10M', standardRadii), 400);
    expect(withDefault).toBe(withExplicit);
  });

  it('FULL mode is based on the 1-ring (entire target)', () => {
    const zoom = calculateFixedZoom('FULL', geometry('AIR_RIFLE_10M', standardRadii), 400);
    // 400 / (45.0 * 1.1) / 5 = 1.616...
    expect(zoom).toBeCloseTo(1.62, 1);
  });

  it.each(['ISSF_PISTOL_25M_RAPID_FIRE_2026', 'ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026'] as const)(
    'fits the entire %s face including padding',
    (targetProfileId) => {
      const target = resolveTargetGeometry({ discipline: 'PISTOL_25M', targetProfileId });
      const zoom = calculateFixedZoom('FULL', target, 400);
      expect(target.ringRadii[5]).toBe(250);
      expect(zoom * 5 * 250).toBeCloseTo(400 / 1.1);
      expect(calculateFixedZoom('RING_4', target)).toBe(1.5);
    },
  );

  it('clamps to MIN or above even for very large radii', () => {
    const hugeRadii = { ...standardRadii, 8: 100000 };
    const zoom = calculateFixedZoom('RING_8', geometry('AIR_RIFLE_10M', hugeRadii), 400);
    expect(zoom).toBe(ZOOM_LIMITS.MIN);
  });

  it('clamps to MAX or below even for very small radii', () => {
    const tinyRadii = { ...standardRadii, 6: 0.001 };
    const zoom = calculateFixedZoom('RING_6', geometry('AIR_RIFLE_10M', tinyRadii), 400);
    expect(zoom).toBe(ZOOM_LIMITS.MAX);
  });

  it('falls back to initial zoom for all disciplines', () => {
    const emptyRadii = {};
    expect(calculateFixedZoom('FULL', geometry('PISTOL_25M', emptyRadii))).toBe(1.5);
    expect(calculateFixedZoom('RING_4', geometry('AIR_RIFLE_10M', emptyRadii))).toBe(3.0);
    expect(calculateFixedZoom('RING_4', geometry('AIR_PISTOL_10M', emptyRadii))).toBe(3.0);
    expect(calculateFixedZoom('RING_4', geometry('RIFLE_50M', emptyRadii))).toBe(2.0);
    expect(calculateFixedZoom('RING_4', geometry('PISTOL_25M', emptyRadii))).toBe(1.5);
    expect(calculateFixedZoom('RING_4', geometry('BEAM_RIFLE_10M', emptyRadii))).toBe(5.0);
  });
});
