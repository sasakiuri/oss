// SPDX-License-Identifier: Apache-2.0

import { MAX_LABEL_SCORE, TARGET_COLORS } from './targetColors';
import type { TargetGeometry } from './targetGeometry';

const SCORE_LABEL_FONT = 'bold 16px sans-serif';
const LABEL_OFFSET = 10;
const RING_LINE_WIDTH = 2;

function drawScoreLabels(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  radii: Readonly<Record<number, number>>,
  scale: number,
  aimingBlackFromScore: number,
): void {
  ctx.font = SCORE_LABEL_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const scores = Object.keys(radii)
    .map(Number)
    .filter((score) => score <= MAX_LABEL_SCORE)
    .sort((a, b) => a - b);
  for (const score of scores) {
    const currentRadius = (radii[score] ?? 0) * scale;
    const nextRadius = (radii[score + 1] ?? 0) * scale;

    // Bias 1-2 point labels outward (prevent clipping, keep within ring width)
    const labelRadius =
      score <= 2
        ? Math.max(currentRadius - LABEL_OFFSET, (currentRadius + nextRadius) / 2)
        : (currentRadius + nextRadius) / 2;

    // Text color based on zone coloring
    const textColor =
      score < aimingBlackFromScore ? TARGET_COLORS.outerRings.labelText : TARGET_COLORS.innerRings.labelText;
    ctx.fillStyle = textColor;

    // Draw in 4 directions
    ctx.fillText(`${score}`, centerX, centerY - labelRadius); // top
    ctx.fillText(`${score}`, centerX, centerY + labelRadius); // bottom
    ctx.fillText(`${score}`, centerX - labelRadius, centerY); // left
    ctx.fillText(`${score}`, centerX + labelRadius, centerY); // right
  }
}

export function drawTarget(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  scale: number,
  geometry: TargetGeometry,
  options?: { showLabels?: boolean; ringLineWidth?: number },
): void {
  // Clear canvas
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  // Background
  ctx.fillStyle = '#1E1E1E';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  const radii = geometry.ringRadii;

  // Draw rings from outside to inside
  const ringScores = Object.keys(radii)
    .map(Number)
    .sort((a, b) => a - b);

  ringScores.forEach((score) => {
    const radius = (radii[score] ?? 0) * scale;

    // Zone-based coloring: the aiming black comes from the face
    if (score >= 10) {
      ctx.fillStyle = TARGET_COLORS.innerTen.fill;
      ctx.strokeStyle = TARGET_COLORS.innerTen.stroke;
    } else if (score >= geometry.aimingBlackFromScore) {
      ctx.fillStyle = TARGET_COLORS.innerRings.fill;
      ctx.strokeStyle = TARGET_COLORS.innerRings.stroke;
    } else {
      ctx.fillStyle = TARGET_COLORS.outerRings.fill;
      ctx.strokeStyle = TARGET_COLORS.outerRings.stroke;
    }

    // Draw ring
    const requestedWidth = options?.ringLineWidth ?? RING_LINE_WIDTH;
    // A tiny ring may be narrower than the stroke. Keep its outside edge at the scoring radius.
    const ringLineWidth = radius <= requestedWidth / 2 ? radius : requestedWidth;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, 2 * Math.PI);
    // Skip fill for the 10-ring only
    if (score !== 10) {
      ctx.fill();
    }
    // Adjust radius to draw the stroke entirely inside the circle
    ctx.lineWidth = ringLineWidth;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius - ringLineWidth / 2, 0, 2 * Math.PI);
    ctx.stroke();
  });

  // Draw score labels
  if (options?.showLabels !== false) {
    drawScoreLabels(ctx, centerX, centerY, radii, scale, geometry.aimingBlackFromScore);
  }
}
