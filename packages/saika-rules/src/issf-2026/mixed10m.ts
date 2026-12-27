import { defineBuiltInRulePack } from '../BuiltInRulePack';
import { type RulePack } from '../RulePack';

import { airFinal, airFinalCourse, airQualification, airQualificationCourse } from './air10mCourses';
import { type AirDiscipline, ISSF_2026_AUTHORITY, PUBLICATION } from './common';
import { build10mFinalCommands } from './finalCommandScript';
import { buildIssfGeneralQualificationMalfunction } from './qualificationMalfunction';

const authority = {
  ...ISSF_2026_AUTHORITY,
  ruleReferences: ['6.3.3.3', '6.6.6', '6.11.8', '6.18'],
} as const;

const qualificationCourse = airQualificationCourse({ matchSeconds: 2400, seriesCount: 3 });
const finalCourse = airFinalCourse({
  minimumParticipants: 8,
  firstStage: { name: 'Three Five-Shot Series', fiveShotSeries: 3 },
  // The checkpoints apply to four team aggregates.
  elimination: { name: 'Nine Single Shots', singleShots: 9, checkpointEverySeries: 3 },
});

const mixedQualificationFiringWindowReview = {
  rules: [
    {
      id: 'issf.6.18.2.4.d.before-preparation-start',
      kind: 'BEFORE_PREPARATION_AND_SIGHTING_START',
      ruleReference: '6.18.2.4(d)',
      reviewGuidance:
        'Determine whether a safety issue warrants disqualification; otherwise register the first competition shot as a miss.',
    },
    {
      id: 'issf.6.18.2.4.g.between-phases',
      kind: 'BETWEEN_PREPARATION_AND_SIGHTING_STOP_AND_MATCH_START',
      ruleReference: '6.18.2.4(g)',
      reviewGuidance:
        'Do not count this shot as a MATCH shot; apply the same first-competition-shot miss procedure as Rule 6.18.2.4(d).',
    },
    {
      id: 'issf.6.11.1.3.after-match-stop',
      kind: 'AFTER_MATCH_STOP',
      ruleReference: '6.11.1.3',
      reviewGuidance:
        'Review shot identification, the required miss, and any best-hit deduction when the shot cannot be identified.',
    },
  ],
} as const;

function mixedQualification(
  eventCode: 'ARMIX30' | 'APMIX30',
  discipline: AirDiscipline,
  displayName: string,
): RulePack {
  return defineBuiltInRulePack({
    schemaVersion: 1,
    id: `ISSF:2026:${eventCode}:QUALIFICATION`,
    eventCode,
    displayName,
    discipline,
    round: 'QUALIFICATION',
    authority,
    capabilities: {
      ...airQualification(discipline, qualificationCourse),
      verification: { topIndividualResults: 0, topTeamResultsWhenPublished: 3 },
      team: { format: 'MIXED_PAIR', membersPerTeam: 2, maximumTeamsPerNation: 2, requiredGenders: ['F', 'M'] },
      publication: PUBLICATION,
      qualificationMalfunction: buildIssfGeneralQualificationMalfunction(['MATCH']),
      firingWindowReview: mixedQualificationFiringWindowReview,
      commands: {
        athleteCallToLineLeadSeconds: 1500,
        setupPeriodSeconds: 600,
        preparationAndSightingSeconds: 900,
        preparationWarningsAtRemainingSeconds: [30],
        matchWarningsAtRemainingSeconds: [],
        resetPauseSeconds: 30,
      },
    },
  });
}

function mixedFinal(
  eventCode: 'ARMIX_FINAL' | 'APMIX_FINAL',
  discipline: AirDiscipline,
  displayName: string,
): RulePack {
  const rifle = discipline === 'AIR_RIFLE_10M';
  return defineBuiltInRulePack({
    schemaVersion: 1,
    id: `ISSF:2026:${eventCode}:FINAL`,
    eventCode,
    displayName,
    discipline,
    round: 'FINAL',
    authority,
    capabilities: {
      ...airFinal(discipline, finalCourse, '6.18.3'),
      verification: { topIndividualResults: 0, topTeamResultsWhenPublished: 3 },
      team: { format: 'MIXED_PAIR', membersPerTeam: 2, maximumTeamsPerNation: 2, requiredGenders: ['F', 'M'] },
      commands: build10mFinalCommands({
        idPrefix: `issf.2026.${eventCode.toLowerCase()}`,
        callToLineLeadSeconds: 510,
        takePositionsLeadSeconds: rifle ? 395 : 375,
        stages: finalCourse.stages,
        ruleReferences: {
          reporting: '6.18.3.4',
          callToLine: '6.18.3.8',
          preparation: '6.18.3.9',
          multiShot: '6.18.4(b)-(g)',
          singleShot: '6.18.4(h)',
          checkpoint: '6.18.3.6, 6.18.4(h)',
          completion: '6.18.4.2',
          shootOff: '6.18.3.6',
        },
      }),
    },
  });
}

export const ISSF_2026_ARMIX30 = mixedQualification(
  'ARMIX30',
  'AIR_RIFLE_10M',
  '10m Air Rifle Mixed Team Qualification',
);
export const ISSF_2026_APMIX30 = mixedQualification(
  'APMIX30',
  'AIR_PISTOL_10M',
  '10m Air Pistol Mixed Team Qualification',
);
export const ISSF_2026_ARMIX_FINAL = mixedFinal('ARMIX_FINAL', 'AIR_RIFLE_10M', '10m Air Rifle Mixed Team Final');
export const ISSF_2026_APMIX_FINAL = mixedFinal('APMIX_FINAL', 'AIR_PISTOL_10M', '10m Air Pistol Mixed Team Final');

export const ISSF_2026_10M_MIXED_RULE_PACKS = Object.freeze([
  ISSF_2026_ARMIX30,
  ISSF_2026_APMIX30,
  ISSF_2026_ARMIX_FINAL,
  ISSF_2026_APMIX_FINAL,
]);
