import { defineBuiltInRulePack } from '../BuiltInRulePack';
import { type RulePack } from '../RulePack';

import { airFinal, airFinalCourse, airQualification, airQualificationCourse } from './air10mCourses';
import {
  type AirDiscipline,
  FINAL_VERIFICATION,
  ISSF_2026_AUTHORITY,
  PUBLICATION,
  QUALIFICATION_COMMANDS,
  QUALIFICATION_FIRING_WINDOW_REVIEW,
  VERIFICATION,
} from './common';
import { build10mFinalCommands } from './finalCommandScript';
import { buildIssfGeneralQualificationMalfunction } from './qualificationMalfunction';

const authority = {
  ...ISSF_2026_AUTHORITY,
  ruleReferences: ['6.3.3.2', '6.11.1', '6.11.9.1', '6.14', '6.15.1', '6.16.5.1', '6.17.2'],
} as const;

const qualificationCourse = airQualificationCourse({ matchSeconds: 4500, seriesCount: 6 });
const finalCourse = airFinalCourse({
  minimumParticipants: 2,
  firstStage: { name: 'First Stage', fiveShotSeries: 2 },
  // ISSF 6.17.2 calls each single shot separately and eliminates after every second shot.
  elimination: { name: 'Elimination Stage', singleShots: 14, checkpointEverySeries: 2 },
});

function qualificationPack(eventCode: 'AR60' | 'AP60', discipline: AirDiscipline, displayName: string): RulePack {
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
      verification: VERIFICATION,
      publication: PUBLICATION,
      qualificationMalfunction: buildIssfGeneralQualificationMalfunction(['MATCH']),
      firingWindowReview: QUALIFICATION_FIRING_WINDOW_REVIEW,
      commands: QUALIFICATION_COMMANDS,
    },
  });
}

export const ISSF_2026_AR60 = qualificationPack('AR60', 'AIR_RIFLE_10M', '10m Air Rifle 60 shots');
export const ISSF_2026_AP60 = qualificationPack('AP60', 'AIR_PISTOL_10M', '10m Air Pistol 60 shots');

function finalPack(eventCode: 'AR60_FINAL' | 'AP60_FINAL', discipline: AirDiscipline, displayName: string): RulePack {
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
      ...airFinal(discipline, finalCourse, '6.17.2'),
      verification: FINAL_VERIFICATION,
      commands: build10mFinalCommands({
        idPrefix: `issf.2026.${eventCode.toLowerCase()}`,
        callToLineLeadSeconds: 600,
        takePositionsLeadSeconds: rifle ? 395 : 375,
        stages: finalCourse.stages,
        ruleReferences: {
          reporting: '6.17.1.3',
          callToLine: '6.17.1.14(c)',
          preparation: '6.17.2(d)',
          multiShot: '6.17.2(e)',
          singleShot: '6.17.2(f)',
          checkpoint: '6.17.2(g)-(h)',
          completion: '6.17.2(i)',
          shootOff: '6.17.2(h)',
        },
      }),
    },
  });
}

export const ISSF_2026_AR60_FINAL = finalPack('AR60_FINAL', 'AIR_RIFLE_10M', '10m Air Rifle Final');
export const ISSF_2026_AP60_FINAL = finalPack('AP60_FINAL', 'AIR_PISTOL_10M', '10m Air Pistol Final');

export const ISSF_2026_10M_RULE_PACKS = Object.freeze([
  ISSF_2026_AR60,
  ISSF_2026_AP60,
  ISSF_2026_AR60_FINAL,
  ISSF_2026_AP60_FINAL,
]);
