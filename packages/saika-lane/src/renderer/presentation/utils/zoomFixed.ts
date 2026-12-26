// SPDX-License-Identifier: Apache-2.0
/** Fits the selected scoring ring to the screen. */

import type { TargetGeometry } from '../components/target/targetGeometry';

import { ZOOM_LIMITS } from './zoomConstants';
import type { ZoomMode } from './zoomModes';

/**
 * Calculate the zoom level for a fixed zoom mode
 *
 * Calculates the zoom level so that the specified scoring ring fits exactly on screen.
 * For AUTO mode, the result of calculateAutoZoom() is used instead,
 * so this function does not perform the calculation (handled by the caller).
 *
 * @param mode - Zoom mode
 * @param geometry - Ring radii (mm) and fallback zoom of the target
 * @param canvasRadius - Canvas radius (in pixels). Default is 400
 * @returns Fixed zoom level (clamped to 0.1-10.0). Returns 0 for AUTO mode
 *
 * @remarks
 * Calculation logic:
 * - `zoom = canvasRadius / (target ring radius in mm * margin coefficient) / 5`
 * - A margin coefficient of 1.1 provides 10% padding
 * - RING_8: 8-ring, RING_6: 6-ring, RING_4: 4-ring, FULL: outermost scoring ring
 */
export function calculateFixedZoom(mode: ZoomMode, geometry: TargetGeometry, canvasRadius: number = 400): number {
  // For AUTO mode, the caller uses calculateAutoZoom()
  if (mode === 'AUTO') {
    return 0;
  }

  const ringScoreMap = { RING_8: 8, RING_6: 6, RING_4: 4 } as const;
  // Rapid-fire targets start at the 5-ring.
  const radii = geometry.ringRadii;
  const radiusMm = mode === 'FULL' ? outerRadius(radii) : radii[ringScoreMap[mode]];

  // If radius data does not exist, return the discipline-specific initial zoom
  if (radiusMm === undefined || radiusMm === null) {
    return geometry.initialZoom;
  }

  // Calculate zoom level
  // Formula: zoom = canvasRadius / (radius in mm * margin coefficient) / 5
  const MARGIN_COEFFICIENT = 1.1; // 10% padding
  const zoom = canvasRadius / (radiusMm * MARGIN_COEFFICIENT) / 5;

  // Clamp zoom to allowed range
  return Math.max(ZOOM_LIMITS.MIN, Math.min(ZOOM_LIMITS.MAX, zoom));
}

function outerRadius(radii: TargetGeometry['ringRadii']) {
  const values = Object.values(radii);
  return values.length ? Math.max(...values) : undefined;
}
