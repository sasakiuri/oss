// SPDX-License-Identifier: Apache-2.0
import { type AirDiscipline, qualificationCourse } from './common';
import { ISSF_2026_FINAL_EST_COMPLAINTS } from './estComplaint';

function airTarget(discipline: AirDiscipline) {
  return {
    scoringProfileId: discipline === 'AIR_RIFLE_10M' ? 'ISSF_AIR_RIFLE_10M_2026' : 'ISSF_AIR_PISTOL_10M_2026',
    scoringGaugeProfileId: 'ISSF_AIR_4_50_2026',
  } as const;
}

function scoring(mode: 'RING' | 'DECIMAL') {
  return {
    mode,
    minimumShotScore: 0,
    maximumSeriesScore: mode === 'DECIMAL' ? 109 : 100,
    precision: mode === 'DECIMAL' ? 1 : 0,
  } as const;
}

export function airQualificationCourse({ matchSeconds, seriesCount }: { matchSeconds: number; seriesCount: number }) {
  return qualificationCourse({
    matchSeconds,
    series: Array.from({ length: seriesCount }, () => ({ shots: 10 })),
  });
}

/** Individual and Mixed Team qualifications use the same scoring per athlete. */
export function airQualification(discipline: AirDiscipline, courseOfFire: ReturnType<typeof airQualificationCourse>) {
  const rifle = discipline === 'AIR_RIFLE_10M';
  const match = courseOfFire.stages[1].series;
  return {
    target: airTarget(discipline),
    scoring: scoring(rifle ? 'DECIMAL' : 'RING'),
    courseOfFire,
    ranking: {
      strategy: rifle ? 'ISSF_6_15_1_DECIMAL_RIFLE' : 'ISSF_6_15_1_FULL_RING',
      totalShots: match.reduce((total, series) => total + series.shots, 0),
      totalSeries: match.length,
    },
  } as const;
}

export function airFinalCourse(format: {
  minimumParticipants: number;
  firstStage: { name: string; fiveShotSeries: number };
  elimination: { name: string; singleShots: number; checkpointEverySeries: number };
}) {
  return {
    hasRelays: false,
    minimumParticipants: format.minimumParticipants,
    maximumParticipants: 8,
    stages: [
      {
        id: 'PREPARATION_AND_SIGHTING',
        name: 'Preparation and Sighting',
        phase: 'PREPARATION',
        series: [{ shots: 0 }],
        timer: { mode: 'series', durationSeconds: 300 },
        requiresNewSession: false,
      },
      {
        id: 'FIRST_STAGE',
        name: format.firstStage.name,
        phase: 'MATCH',
        series: Array.from({ length: format.firstStage.fiveShotSeries }, () => ({ shots: 5 })),
        timer: { mode: 'series', durationSeconds: 250 },
        requiresNewSession: true,
      },
      {
        id: 'ELIMINATION_STAGE',
        name: format.elimination.name,
        phase: 'MATCH',
        series: Array.from({ length: format.elimination.singleShots }, () => ({ shots: 1 })),
        timer: { mode: 'shot', durationSeconds: 50 },
        requiresNewSession: false,
        elimination: {
          athletesPerCheckpoint: 1,
          checkpointUnit: 'series',
          checkpointEverySeries: format.elimination.checkpointEverySeries,
          tieResolution: 'shoot-off',
        },
      },
    ],
  } as const;
}

/** Derive ranking totals from the same stages used by the command script. */
export function airFinal(
  discipline: AirDiscipline,
  courseOfFire: ReturnType<typeof airFinalCourse>,
  finalRuleReference: string,
) {
  const [, first, elimination] = courseOfFire.stages;
  const stage1Shots = first.series.reduce((total, series) => total + series.shots, 0);
  return {
    estComplaints: ISSF_2026_FINAL_EST_COMPLAINTS,
    target: airTarget(discipline),
    scoring: scoring('DECIMAL'),
    courseOfFire,
    ranking: {
      strategy: 'FINAL_SCORE',
      totalShots: elimination.series.reduce((total, series) => total + series.shots, stage1Shots),
      totalSeries: first.series.length + elimination.series.length,
      stage1Shots,
      finalRuleReference,
    },
  } as const;
}
