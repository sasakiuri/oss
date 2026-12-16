// SPDX-License-Identifier: MIT
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { drawTarget } from '@/renderer/presentation/components/target/TargetRingRenderer';
import { SeriesTargetCanvas } from '@/renderer/presentation/screens/print/components/SeriesTargetCanvas';
import type { ScoreSheetShotDto } from '@/shared/ipc/contracts';

vi.mock('@/renderer/presentation/components/target/TargetRingRenderer', () => ({
  drawTarget: vi.fn(),
}));

function createCanvasContext(): CanvasRenderingContext2D {
  return {
    scale: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
}

function createShot(shotNumber: number, seriesNumber: number): ScoreSheetShotDto {
  return {
    shotNumber,
    seriesNumber,
    value: 100,
    integerValue: 10,
    x: 0,
    y: 0,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SeriesTargetCanvas', () => {
  it('numbers all supplied shots sequentially when requested', () => {
    const context = createCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
    const shots = [createShot(1, 1), createShot(2, 1), createShot(1, 2)];

    render(<SeriesTargetCanvas shots={shots} discipline="AIR_RIFLE_10M" sequentialShotNumbers />);

    const labels = (context.fillText as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]);
    expect(labels).toEqual(['1', '2', '3']);
  });

  it('uses each shot number by default', () => {
    const context = createCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
    const shots = [createShot(1, 1), createShot(2, 1), createShot(1, 2)];

    render(<SeriesTargetCanvas shots={shots} discipline="AIR_RIFLE_10M" />);

    const labels = (context.fillText as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]);
    expect(labels).toEqual(['1', '2', '1']);
  });

  describe('target face and scoring gauge', () => {
    const PRECISION_RINGS = { 10: 25, 9: 50, 8: 75, 7: 100, 6: 125, 5: 150, 4: 175, 3: 200, 2: 225, 1: 250 };
    const RAPID_FIRE_RINGS = { 10: 50, 9: 90, 8: 130, 7: 170, 6: 210, 5: 250 };

    function scoredShot(
      shotNumber: number,
      seriesNumber: number,
      profiles: Pick<ScoreSheetShotDto, 'targetProfileId' | 'scoringGaugeProfileId'>,
    ): ScoreSheetShotDto {
      return { ...createShot(shotNumber, seriesNumber), ...profiles };
    }

    function draw(shots: ScoreSheetShotDto[], sequentialShotNumbers = false) {
      const context = createCanvasContext();
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
      vi.mocked(drawTarget).mockClear();

      render(
        <SeriesTargetCanvas shots={shots} discipline="PISTOL_25M" sequentialShotNumbers={sequentialShotNumbers} />,
      );

      const geometry = vi.mocked(drawTarget).mock.calls[0]![4];
      return {
        geometry: { ringRadii: geometry.ringRadii, gaugeRadiusMm: geometry.gaugeRadiusMm },
        markerRadius: (context.arc as ReturnType<typeof vi.fn>).mock.calls[0]![2] as number,
      };
    }

    const rapidFire = {
      targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
      scoringGaugeProfileId: 'ISSF_CENTER_FIRE_9_65_2026',
    };
    const precision = {
      targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
      scoringGaugeProfileId: 'ISSF_CENTER_FIRE_9_65_2026',
    };

    it('draws a rapid-fire series on the rapid-fire face with the gauge its shots were scored with', () => {
      const series = [1, 2, 3, 4, 5].map((shotNumber) => scoredShot(shotNumber, 3, rapidFire));

      const { geometry, markerRadius } = draw(series);

      expect(geometry).toEqual({ ringRadii: RAPID_FIRE_RINGS, gaugeRadiusMm: 4.825 });
      // Shots at the centre fit inside the 50 mm 10-ring, viewed with a 10% margin on the 120 px canvas.
      expect(markerRadius).toBeCloseTo(4.825 * ((120 / 2 - 4) / (50 * 1.1)), 9);
    });

    it('draws the whole match on the face and gauge all its shots share', () => {
      const shots = [scoredShot(1, 2, rapidFire), scoredShot(1, 3, rapidFire)];

      expect(draw(shots, true).geometry).toEqual({ ringRadii: RAPID_FIRE_RINGS, gaugeRadiusMm: 4.825 });
    });

    it('draws shots of different faces on the discipline default face with the gauge they share', () => {
      const shots = [scoredShot(1, 2, precision), scoredShot(1, 4, rapidFire)];

      expect(draw(shots, true).geometry).toEqual({ ringRadii: PRECISION_RINGS, gaugeRadiusMm: 4.825 });
    });

    it('draws shots with unknown profiles on the discipline default face and gauge', () => {
      const unknown = { targetProfileId: 'RETIRED_FACE', scoringGaugeProfileId: 'RETIRED_GAUGE' };
      const shots = [scoredShot(1, 2, unknown), scoredShot(2, 2, unknown)];

      expect(draw(shots).geometry).toEqual({ ringRadii: PRECISION_RINGS, gaugeRadiusMm: 2.8 });
    });
  });
});
