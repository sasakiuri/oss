// SPDX-License-Identifier: Apache-2.0
import type { ScoringMode } from './RulePackDefinition';
import type { TargetDiscipline } from './TargetDiscipline';

// The existing local Beam qualifications have no adopted edition or Rule Pack identity.
const course = {
  sightingSeconds: 600,
  matchSeconds: 2700,
  seriesCount: 6,
  shotsPerSeries: 10,
} as const;

type BeamCourse = typeof course & {
  readonly discipline: Extract<TargetDiscipline, `BEAM_${string}`>;
  readonly scoring: ScoringMode;
};

export const LOCAL_BEAM_QUALIFICATIONS = Object.freeze({
  BR60S: Object.freeze({ ...course, discipline: 'BEAM_RIFLE_10M', scoring: 'DECIMAL' }),
  BP60: Object.freeze({ ...course, discipline: 'BEAM_PISTOL_10M', scoring: 'RING' }),
}) satisfies Record<string, BeamCourse>;

export type LocalBeamEvent = keyof typeof LOCAL_BEAM_QUALIFICATIONS;
