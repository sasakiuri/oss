// SPDX-License-Identifier: Apache-2.0

/** Zone color scheme */
export type ZoneColors = {
  readonly fill: string;
  readonly stroke: string;
  readonly labelText: string;
};

/** 10-point ring color scheme */
export type InnerTenColors = {
  readonly fill: string;
  readonly stroke: string;
};

/** Target color palette (common across all faces) */
export type TargetColorPalette = {
  readonly outerRings: ZoneColors;
  readonly innerRings: ZoneColors;
  readonly innerTen: InnerTenColors;
};

/** Colours of the rings outside the aiming black, inside it and of the 10-ring, on every face. */
export const TARGET_COLORS: TargetColorPalette = {
  outerRings: { fill: '#E0E0E0', stroke: '#2D2D2D', labelText: '#2D2D2D' },
  innerRings: { fill: '#02C38D', stroke: '#FFFFFF', labelText: '#FFFFFF' },
  innerTen: { fill: '#FFFFFF', stroke: '#FFFFFF' },
};

/** Highest ring score that carries a score label. */
export const MAX_LABEL_SCORE = 8;
