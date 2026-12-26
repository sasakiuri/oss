// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_TARGET_SCORING_PROFILE_BY_DISCIPLINE,
  getScoringGaugeRadiusMm,
  getTargetRingRadii,
  getTargetScoringProfile,
  type ScoringGaugeProfileId,
  type TargetScoringProfileId,
} from '@sasakiuri/saika-rules';

import type { Discipline } from '@/shared/ipc/contracts';

/** Zoom used when there is too little shot data, or no ring radius, to calculate a level. */
const INITIAL_ZOOM: Readonly<Record<Discipline, number>> = Object.freeze({
  AIR_RIFLE_10M: 3.0,
  AIR_PISTOL_10M: 3.0,
  RIFLE_50M: 2.0,
  RIFLE_300M: 1.0,
  PISTOL_50M: 1.5,
  PISTOL_25M: 1.5,
  BEAM_RIFLE_10M: 5.0,
  BEAM_PISTOL_10M: 3.0,
});

/** What the target drawing and the zoom need: the face's rings and aiming black, the shot footprint and the fallback zoom. */
export interface TargetGeometry {
  /** Physical scoring-ring radii (mm) by score, from the shared target-profile registry. */
  readonly ringRadii: Readonly<Record<number, number>>;
  /** Score of the outermost ring drawn inside the aiming black. */
  readonly aimingBlackFromScore: number;
  /** Scoring-gauge radius (mm), drawn as the shot marker. */
  readonly gaugeRadiusMm: number;
  /** Zoom used when there is too little shot data, or no ring radius, to calculate a level. */
  readonly initialZoom: number;
}

/**
 * Resolves the drawing geometry of a target. A stage-selected face replaces the discipline's default face, and an
 * event-selected gauge replaces the default gauge. The default gauge is the one of the discipline's default face,
 * also when a stage selects another face.
 */
export function resolveTargetGeometry({
  discipline,
  targetProfileId,
  scoringGaugeProfileId,
}: {
  discipline: Discipline;
  targetProfileId?: TargetScoringProfileId | undefined;
  scoringGaugeProfileId?: ScoringGaugeProfileId | undefined;
}): TargetGeometry {
  const defaultProfileId = DEFAULT_TARGET_SCORING_PROFILE_BY_DISCIPLINE[discipline];
  if (!defaultProfileId) {
    throw new Error(`Unknown discipline: ${discipline}`);
  }
  const defaultProfile = getTargetScoringProfile(defaultProfileId);
  const face = targetProfileId ? getTargetScoringProfile(targetProfileId) : defaultProfile;
  return {
    ringRadii: getTargetRingRadii(face),
    aimingBlackFromScore: face.aimingBlackFromScore,
    gaugeRadiusMm: getScoringGaugeRadiusMm(scoringGaugeProfileId ?? defaultProfile.defaultScoringGaugeProfileId),
    initialZoom: INITIAL_ZOOM[discipline],
  };
}
