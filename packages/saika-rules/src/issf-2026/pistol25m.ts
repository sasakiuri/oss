import { defineBuiltInRulePack, type BuiltInStage } from '../BuiltInRulePack';
import {
  type FinalRankingCheckpoint,
  type RulePack,
  type QualificationTimedTargetRecoveryCapability,
  type RuleSeries,
  type TimedTargetProgram,
} from '../RulePack';

import { FINAL_VERIFICATION, ISSF_2026_AUTHORITY, PUBLICATION, VERIFICATION } from './common';
import { ISSF_2026_FINAL_EST_COMPLAINTS } from './estComplaint';
import {
  buildIssf25mPistolWomenFinalCommandScript,
  buildIssf25mRapidFirePistolMenFinalCommandScript,
} from './pistol25mFinalCommandScript';
import {
  nominalSeconds,
  pistolFinal,
  precisionRapidPrograms,
  rapidFire,
  rapidFireFinal,
  standard,
} from './pistol25mPrograms';
import { buildIssf25mQualificationMalfunction } from './qualificationMalfunction';

const authority = {
  ...ISSF_2026_AUTHORITY,
  ruleReferences: ['6.4.12', '6.4.13', '8.7.6', '8.8.1', '8.8.2.3', '8.9.1'],
} as const;

const preparationStage = {
  id: 'PREPARATION',
  name: 'Preparation',
  phase: 'PREPARATION',
  series: [{ shots: 0 }],
  timer: { mode: 'stage', durationSeconds: 180 },
  requiresNewSession: false,
} as const;

const qualificationCommands = {
  athleteCallToLineLeadSeconds: 600,
  preparationAndSightingSeconds: preparationStage.timer.durationSeconds,
  preparationWarningsAtRemainingSeconds: [],
  matchWarningsAtRemainingSeconds: [],
} as const;

function courseTotals(stages: readonly BuiltInStage[]) {
  const series = stages.filter((stage) => stage.phase === 'MATCH').flatMap((stage) => stage.series);
  return { totalShots: series.reduce((total, entry) => total + entry.shots, 0), totalSeries: series.length };
}

function qualificationCourse(stages: readonly BuiltInStage[]) {
  return {
    courseOfFire: { hasRelays: true, stages: [preparationStage, ...stages] },
    ranking: { strategy: 'ISSF_6_15_1_FULL_RING', ...courseTotals(stages) },
  } as const;
}

function timedSeries(program: TimedTargetProgram, label: string): RuleSeries {
  return { shots: 5, label, timedTargetProgramId: program.id };
}

function rapidFireStage(stageNumber: 1 | 2): BuiltInStage {
  return {
    id: `STAGE_${stageNumber}`,
    name: `Stage ${stageNumber} — 30 shots`,
    phase: 'MATCH',
    series: rapidFire.matches.flatMap((program) =>
      [1, 2].map((number) => timedSeries(program, `${nominalSeconds(program)} second series ${number}`)),
    ),
    timer: { mode: 'series', durationSeconds: nominalSeconds(rapidFire.sighting) },
    requiresNewSession: stageNumber === 1,
    seriesTransition: 'OFFICIAL_COMMAND',
    targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
    sightingTimedTargetProgramId: rapidFire.sighting.id,
  };
}

const rapidFireStages = [rapidFireStage(1), rapidFireStage(2)];

function repeatInterruptedSeries(
  stages: readonly BuiltInStage[],
): QualificationTimedTargetRecoveryCapability['interruption'] {
  return {
    extraSightingWhenLongerThanSeconds: 900,
    extraSightingSeriesShots: 5,
    extraSightingRuleReference: '8.8.1(a)',
    stages: stages.map(({ id }) => ({
      stageId: id,
      seriesRecovery: { treatment: 'ANNUL_AND_REPEAT' as const },
      ruleReference: '8.8.1(b)',
    })),
  };
}

export const ISSF_2026_RFPM: RulePack = defineBuiltInRulePack({
  schemaVersion: 1,
  id: 'ISSF:2026:RFPM:QUALIFICATION',
  eventCode: 'RFPM',
  displayName: '25m Rapid Fire Pistol 60 shots',
  discipline: 'PISTOL_25M',
  round: 'QUALIFICATION',
  authority,
  capabilities: {
    target: {
      scoringProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
      scoringGaugeProfileId: 'ISSF_SMALLBORE_5_60_2026',
    },
    scoring: { mode: 'RING', minimumShotScore: 0, maximumSeriesScore: 50, precision: 0 },
    ...qualificationCourse(rapidFireStages),
    verification: VERIFICATION,
    publication: PUBLICATION,
    qualificationMalfunction: buildIssf25mQualificationMalfunction({
      claimLimit: { sightingClaims: 'PROHIBITED', maximum: 1, scope: 'EACH_30_SHOT_STAGE' },
      stages: rapidFireStages.map(({ id }) => ({
        stageId: id,
        treatment: {
          type: 'REPEAT_FULL_SERIES' as const,
          shots: 5,
          scoreCombination: 'LOWEST_PER_TARGET' as const,
          scoreCount: 5,
          secondMalfunction: 'ZERO_FILL_ROW_WITH_MOST_RECORDED_SHOTS' as const,
          incidentForm: 'RFPM' as const,
        },
        ruleReference: '8.9.4.5',
      })),
      incidentForm: 'RFPM',
    }),
    commands: qualificationCommands,
    timedTarget: {
      signalSystem: 'EST_RED_GREEN_OR_TURNING_TARGETS',
      programs: rapidFire.programs,
      recovery: withTargetFailure({
        procedure: 'QUALIFICATION',
        missingShotComplaints: rapidFireStages.map(({ id }) => ({
          stageId: id,
          notification: 'AFTER_SERIES' as const,
          seriesRepeatAllowed: false as const,
          ruleReference: '8.10.3(c-d), 6.10.8',
        })),
        interruption: repeatInterruptedSeries(rapidFireStages),
        ruleReferences: ['8.8.1(a-b)'],
      }),
    },
  },
});

function precisionRapidPack(input: { eventCode: 'P25' | 'CFP'; displayName: string }): RulePack {
  const targets = precisionRapidPrograms(input.eventCode);
  const precisionStage: BuiltInStage = {
    id: 'PRECISION_STAGE',
    name: 'Precision Stage',
    phase: 'MATCH',
    series: Array.from({ length: 6 }, (_, index) =>
      timedSeries(targets.precisionMatch, `Precision series ${index + 1}`),
    ),
    timer: { mode: 'series', durationSeconds: nominalSeconds(targets.precisionMatch) },
    requiresNewSession: true,
    seriesTransition: 'OFFICIAL_COMMAND',
    targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
    sightingTimedTargetProgramId: targets.precisionSighting.id,
  };
  const rapidStage: BuiltInStage = {
    id: 'RAPID_FIRE_STAGE',
    name: 'Rapid-Fire Stage',
    phase: 'MATCH',
    series: Array.from({ length: 6 }, (_, index) => timedSeries(targets.rapidMatch, `Rapid-fire series ${index + 1}`)),
    // Nominal duration of each individual exposure; the timed-target
    // capability supplies the five exposure/red intervals and EST after-time.
    timer: { mode: 'series', durationSeconds: nominalSeconds(targets.rapidMatch) },
    requiresNewSession: false,
    seriesTransition: 'OFFICIAL_COMMAND',
    targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
    sightingTimedTargetProgramId: targets.rapidSighting.id,
  };
  return defineBuiltInRulePack({
    schemaVersion: 1,
    id: `ISSF:2026:${input.eventCode}:QUALIFICATION`,
    eventCode: input.eventCode,
    displayName: input.displayName,
    discipline: 'PISTOL_25M',
    round: 'QUALIFICATION',
    authority,
    capabilities: {
      target: {
        scoringProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
        scoringGaugeProfileId: input.eventCode === 'CFP' ? 'ISSF_CENTER_FIRE_9_65_2026' : 'ISSF_SMALLBORE_5_60_2026',
      },
      scoring: { mode: 'RING', minimumShotScore: 0, maximumSeriesScore: 50, precision: 0 },
      ...qualificationCourse([precisionStage, rapidStage]),
      verification: VERIFICATION,
      publication: PUBLICATION,
      qualificationMalfunction: buildIssf25mQualificationMalfunction({
        claimLimit: { sightingClaims: 'PROHIBITED', maximum: 1, scope: 'EACH_30_SHOT_STAGE' },
        stages: [
          {
            stageId: precisionStage.id,
            treatment: {
              type: 'COMPLETE_REMAINING_SHOTS',
              execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 48 },
              scoreCombination: 'NORMAL_SERIES',
              incidentForm: 'IR',
            },
            ruleReference: '8.9.4.6',
          },
          {
            stageId: rapidStage.id,
            treatment: {
              type: 'COMPLETE_REMAINING_SHOTS',
              execution: { mode: 'FIRST_EXPOSURE_OF_NEXT_SERIES' },
              scoreCombination: 'NORMAL_SERIES',
              incidentForm: 'IR',
            },
            ruleReference: '8.9.4.6',
          },
        ],
        incidentForm: 'IR',
      }),
      commands: qualificationCommands,
      timedTarget: {
        signalSystem: 'EST_RED_GREEN_OR_TURNING_TARGETS',
        programs: targets.programs,
        recovery: withTargetFailure({
          procedure: 'QUALIFICATION',
          missingShotComplaints: [
            {
              stageId: precisionStage.id,
              notification: 'BEFORE_NEXT_SHOT',
              seriesRepeatAllowed: false,
              ruleReference: '8.10.3(a-b,d), 6.10.8',
            },
            {
              stageId: rapidStage.id,
              notification: 'AFTER_SERIES',
              seriesRepeatAllowed: false,
              ruleReference: '8.10.3(c-d), 6.10.8',
            },
          ],
          interruption: {
            extraSightingWhenLongerThanSeconds: 900,
            extraSightingSeriesShots: 5,
            extraSightingRuleReference: '8.8.1(a)',
            stages: [
              {
                stageId: precisionStage.id,
                seriesRecovery: {
                  treatment: 'COMPLETE_REMAINING_SHOTS',
                  completion: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 48 },
                },
                ruleReference: '8.8.1(c-d)',
              },
              {
                stageId: rapidStage.id,
                seriesRecovery: {
                  treatment: 'COMPLETE_REMAINING_SHOTS',
                  completion: { mode: 'FIRST_EXPOSURE_OF_NEXT_SERIES' },
                },
                ruleReference: '8.8.1(c)',
              },
            ],
          },
          ruleReferences: ['8.8.1(a,c-d)'],
        }),
      },
    },
  });
}

export const ISSF_2026_P25 = precisionRapidPack({
  eventCode: 'P25',
  displayName: '25m Pistol 60 shots',
});

export const ISSF_2026_CFP = precisionRapidPack({
  eventCode: 'CFP',
  displayName: '25m Centre Fire Pistol 60 shots',
});

function standardStage(program: TimedTargetProgram, index: number): BuiltInStage {
  const seconds = nominalSeconds(program);
  return {
    id: `STAGE_${index}_${seconds}_SECONDS`,
    name: `Stage ${index} — ${seconds} seconds`,
    phase: 'MATCH',
    series: Array.from({ length: 4 }, (_, seriesIndex) =>
      timedSeries(program, `${seconds} second series ${seriesIndex + 1}`),
    ),
    timer: { mode: 'series', durationSeconds: seconds },
    requiresNewSession: index === 1,
    seriesTransition: 'OFFICIAL_COMMAND',
    targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
    ...(index === 1 ? { sightingTimedTargetProgramId: standard.sighting.id } : {}),
  };
}

const standardStages = standard.matches.map((program, index) => standardStage(program, index + 1));

export const ISSF_2026_STDP: RulePack = defineBuiltInRulePack({
  schemaVersion: 1,
  id: 'ISSF:2026:STDP:QUALIFICATION',
  eventCode: 'STDP',
  displayName: '25m Standard Pistol 60 shots',
  discipline: 'PISTOL_25M',
  round: 'QUALIFICATION',
  authority,
  capabilities: {
    target: {
      scoringProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
      scoringGaugeProfileId: 'ISSF_SMALLBORE_5_60_2026',
    },
    scoring: { mode: 'RING', minimumShotScore: 0, maximumSeriesScore: 50, precision: 0 },
    ...qualificationCourse(standardStages),
    verification: VERIFICATION,
    publication: PUBLICATION,
    qualificationMalfunction: buildIssf25mQualificationMalfunction({
      claimLimit: {
        sightingClaims: 'PROHIBITED',
        maximum: 2,
        scope: 'SIXTY_SHOT_MATCH',
        exceptionalTwoPartMaximumPerPart: 1,
      },
      stages: standardStages.map(({ id }) => ({
        stageId: id,
        treatment: {
          type: 'REPEAT_FULL_SERIES' as const,
          shots: 5,
          scoreCombination: 'LOWEST_OVERALL' as const,
          scoreCount: 5,
          secondMalfunction: 'ZERO_FILL_ROW_WITH_MOST_RECORDED_SHOTS' as const,
          incidentForm: 'STDP' as const,
        },
        ruleReference: '8.9.4.5',
      })),
      incidentForm: 'STDP',
    }),
    commands: qualificationCommands,
    timedTarget: {
      signalSystem: 'EST_RED_GREEN_OR_TURNING_TARGETS',
      programs: standard.programs,
      recovery: withTargetFailure({
        procedure: 'QUALIFICATION',
        missingShotComplaints: standardStages.map(({ id, timer }) => {
          const beforeNextShot = timer.durationSeconds === 150;
          return {
            stageId: id,
            notification: beforeNextShot ? ('BEFORE_NEXT_SHOT' as const) : ('AFTER_SERIES' as const),
            seriesRepeatAllowed: false as const,
            ruleReference: beforeNextShot ? '8.10.3(a-b,d), 6.10.8' : '8.10.3(c-d), 6.10.8',
          };
        }),
        interruption: repeatInterruptedSeries(standardStages),
        ruleReferences: ['8.7.6.5(h-i)', '8.8.1(a-b)'],
      }),
    },
  },
});

function finalStages(input: {
  name: string;
  preparationSeconds: number;
  seriesCount: number;
  targets: { sighting: TimedTargetProgram; match: TimedTargetProgram };
}) {
  const { sighting, match } = input.targets;
  return [
    {
      ...preparationStage,
      timer: { mode: 'stage', durationSeconds: input.preparationSeconds },
    },
    {
      id: 'FINAL_SERIES',
      name: input.name,
      phase: 'MATCH',
      series: Array.from({ length: input.seriesCount }, (_, index) => timedSeries(match, `Final series ${index + 1}`)),
      timer: { mode: 'series', durationSeconds: nominalSeconds(match) },
      requiresNewSession: true,
      seriesTransition: 'OFFICIAL_COMMAND',
      targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026',
      sightingTimedTargetProgramId: sighting.id,
    },
  ] as const satisfies readonly BuiltInStage[];
}

const finalsStartNumberTieResolution = {
  type: 'FINAL_START_NUMBER',
  lowerNumberRanksHigher: true,
} as const;

const shootOffTieResolution = { type: 'SHOOT_OFF' } as const;

const rapidFireFinalStages = finalStages({
  name: 'Four-Second Final Series',
  preparationSeconds: 60,
  seriesCount: 8,
  targets: rapidFireFinal,
});

const rapidFireFinalCheckpoints = [
  { afterMatchShot: 15, rank: 8, tieResolution: finalsStartNumberTieResolution },
  { afterMatchShot: 15, rank: 7, tieResolution: finalsStartNumberTieResolution },
  { afterMatchShot: 20, rank: 6, tieResolution: finalsStartNumberTieResolution },
  { afterMatchShot: 25, rank: 5, tieResolution: finalsStartNumberTieResolution },
  { afterMatchShot: 30, rank: 4, tieResolution: shootOffTieResolution },
  { afterMatchShot: 35, rank: 3, tieResolution: shootOffTieResolution },
  { afterMatchShot: 40, rank: 2, tieResolution: shootOffTieResolution },
] as const satisfies readonly FinalRankingCheckpoint[];

export const ISSF_2026_RFPM_FINAL: RulePack = defineBuiltInRulePack({
  schemaVersion: 1,
  id: 'ISSF:2026:RFPM:FINAL',
  eventCode: 'RFPM_FINAL',
  displayName: '25m Rapid Fire Pistol Men Final',
  discipline: 'PISTOL_25M',
  round: 'FINAL',
  authority: {
    ...authority,
    ruleReferences: ['6.4.12', '6.4.13', '6.17.4'],
  },
  capabilities: {
    estComplaints: ISSF_2026_FINAL_EST_COMPLAINTS,
    target: {
      scoringProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026',
      scoringGaugeProfileId: 'ISSF_SMALLBORE_5_60_2026',
    },
    scoring: { mode: 'DECIMAL', minimumShotScore: 0, maximumSeriesScore: 109, precision: 1 },
    resultProjection: {
      type: 'HIT_MISS',
      source: 'EFFECTIVE_SCORE_X10',
      hitThresholdX10: 97,
      hitValueX10: 10,
      missValueX10: 0,
      displayUnit: 'HITS',
      preserveSourceScore: true,
      ruleReference: '6.17.4(d)',
    },
    finalSeriesAdjudication: {
      incidents: [
        {
          kind: 'LATE_OR_UNFIRED_SHOT',
          label: 'Late or unfired shot',
          ruleReference: '6.17.4(m)',
          reviewGuidance: [
            'Identify every overtime or unfired shot in the five-shot series and mark an overtime shot OT.',
            'The source shot is a miss; deduct one additional hit from that series for each occurrence.',
          ],
          warningBeforePenalty: false,
          consequences: [
            {
              when: 'EACH_OCCURRENCE',
              action: 'DEDUCT',
              amount: 1,
              unit: 'HITS',
              sourceShotTreatment: 'MISS',
            },
          ],
        },
        {
          kind: 'MULTIPLE_SHOTS_SAME_TARGET',
          label: 'Two shots on the same target',
          ruleReference: '6.17.4(m)',
          reviewGuidance: [
            'Identify the second shot on the same target and count that shot as a miss.',
            'Deduct one additional hit from the score for that series.',
          ],
          warningBeforePenalty: false,
          consequences: [
            {
              when: 'EACH_OCCURRENCE',
              action: 'DEDUCT',
              amount: 1,
              unit: 'HITS',
              sourceShotTreatment: 'MISS',
            },
          ],
        },
        {
          kind: 'READY_POSITION',
          label: 'READY position violation',
          ruleReference: '6.17.4(n)',
          reviewGuidance: [
            'At least two Competition Jury Members must signal that the arm was raised too soon or not lowered sufficiently.',
            'Apply a two-hit deduction for the first violation in the Final and disqualify for a repetition.',
          ],
          minimumConcurringJuryMembers: 2,
          warningBeforePenalty: false,
          consequences: [
            { when: 'FIRST_VIOLATION', action: 'DEDUCT', amount: 2, unit: 'HITS' },
            { when: 'SECOND_OR_LATER', action: 'DISQUALIFY', classification: 'DSQ' },
          ],
        },
      ],
    },
    courseOfFire: {
      hasRelays: false,
      minimumParticipants: 2,
      maximumParticipants: 8,
      stages: rapidFireFinalStages,
    },
    ranking: {
      strategy: 'FINAL_SCORE',
      ...courseTotals(rapidFireFinalStages),
      stage1Shots: 15,
      finalRuleReference: '6.17.4',
      finalCheckpoints: rapidFireFinalCheckpoints,
    },
    verification: FINAL_VERIFICATION,
    commands: {
      athleteCallToLineLeadSeconds: 660,
      preparationAndSightingSeconds: rapidFireFinalStages[0].timer.durationSeconds,
      preparationWarningsAtRemainingSeconds: [],
      matchWarningsAtRemainingSeconds: [],
      finalScript: buildIssf25mRapidFirePistolMenFinalCommandScript(
        rapidFireFinalStages,
        rapidFireFinalCheckpoints,
        rapidFireFinal.programs,
      ),
    },
    timedTarget: {
      signalSystem: 'EST_RED_GREEN_OR_TURNING_TARGETS',
      programs: rapidFireFinal.programs,
      recovery: {
        procedure: 'FINAL',
        sightingMalfunctionClaimsAllowed: false,
        malfunctionClaims: { maximum: 1, scope: 'FINAL' },
        allowableMalfunctionRemedy: 'REPEAT_SERIES',
        remedyReadySeconds: 20,
        nonAllowableMalfunctionPenaltyHits: 2,
        ruleReferences: ['6.17.4(o)'],
      },
    },
  },
});

const pistolFinalStages = finalStages({
  name: 'Rapid-Fire Final Series',
  preparationSeconds: 120,
  seriesCount: 10,
  targets: pistolFinal,
});

const pistolFinalCheckpoints = [
  { afterMatchShot: 20, rank: 8, tieResolution: shootOffTieResolution },
  { afterMatchShot: 25, rank: 7, tieResolution: shootOffTieResolution },
  { afterMatchShot: 30, rank: 6, tieResolution: shootOffTieResolution },
  { afterMatchShot: 35, rank: 5, tieResolution: shootOffTieResolution },
  { afterMatchShot: 40, rank: 4, tieResolution: shootOffTieResolution },
  { afterMatchShot: 45, rank: 3, tieResolution: shootOffTieResolution },
  { afterMatchShot: 50, rank: 2, tieResolution: shootOffTieResolution },
] as const satisfies readonly FinalRankingCheckpoint[];

export const ISSF_2026_P25_FINAL: RulePack = defineBuiltInRulePack({
  schemaVersion: 1,
  id: 'ISSF:2026:P25:FINAL',
  eventCode: 'P25_FINAL',
  displayName: '25m Pistol Women Final',
  discipline: 'PISTOL_25M',
  round: 'FINAL',
  authority: {
    ...authority,
    ruleReferences: ['6.4.12', '6.4.13', '6.17.5'],
  },
  capabilities: {
    estComplaints: ISSF_2026_FINAL_EST_COMPLAINTS,
    target: {
      scoringProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026',
      scoringGaugeProfileId: 'ISSF_SMALLBORE_5_60_2026',
    },
    scoring: { mode: 'DECIMAL', minimumShotScore: 0, maximumSeriesScore: 109, precision: 1 },
    resultProjection: {
      type: 'HIT_MISS',
      source: 'EFFECTIVE_SCORE_X10',
      hitThresholdX10: 102,
      hitValueX10: 10,
      missValueX10: 0,
      displayUnit: 'HITS',
      preserveSourceScore: true,
      ruleReference: '6.17.5(c)',
    },
    finalSeriesAdjudication: {
      incidents: [
        {
          kind: 'READY_POSITION',
          label: 'READY position violation',
          ruleReference: '6.17.5(j)',
          reviewGuidance: [
            'At least two Competition Jury Members must signal that the arm was raised too soon or not lowered sufficiently.',
            'Apply a two-hit deduction for the first violation in the Final and disqualify for a second violation.',
          ],
          minimumConcurringJuryMembers: 2,
          warningBeforePenalty: false,
          consequences: [
            { when: 'FIRST_VIOLATION', action: 'DEDUCT', amount: 2, unit: 'HITS' },
            { when: 'SECOND_OR_LATER', action: 'DISQUALIFY', classification: 'DSQ' },
          ],
        },
      ],
    },
    courseOfFire: {
      hasRelays: false,
      minimumParticipants: 2,
      maximumParticipants: 8,
      stages: pistolFinalStages,
    },
    ranking: {
      strategy: 'FINAL_SCORE',
      ...courseTotals(pistolFinalStages),
      stage1Shots: 20,
      finalRuleReference: '6.17.5',
      finalCheckpoints: pistolFinalCheckpoints,
    },
    verification: FINAL_VERIFICATION,
    commands: {
      athleteCallToLineLeadSeconds: 600,
      preparationAndSightingSeconds: pistolFinalStages[0].timer.durationSeconds,
      preparationWarningsAtRemainingSeconds: [],
      matchWarningsAtRemainingSeconds: [],
      finalScript: buildIssf25mPistolWomenFinalCommandScript(
        pistolFinalStages,
        pistolFinalCheckpoints,
        pistolFinal.programs,
      ),
    },
    timedTarget: {
      signalSystem: 'EST_RED_GREEN_OR_TURNING_TARGETS',
      programs: pistolFinal.programs,
      recovery: {
        procedure: 'FINAL',
        sightingMalfunctionClaimsAllowed: false,
        malfunctionClaims: { maximum: 1, scope: 'FINAL' },
        allowableMalfunctionRemedy: 'COMPLETE_SERIES',
        remedyReadySeconds: 15,
        ruleReferences: ['6.17.5(k)'],
      },
    },
  },
});

export const ISSF_2026_25M_PISTOL_QUALIFICATION_RULE_PACKS = Object.freeze([
  ISSF_2026_RFPM,
  ISSF_2026_P25,
  ISSF_2026_CFP,
  ISSF_2026_STDP,
]);

export const ISSF_2026_25M_PISTOL_FINAL_RULE_PACKS = Object.freeze([ISSF_2026_RFPM_FINAL, ISSF_2026_P25_FINAL]);

export const ISSF_2026_25M_PISTOL_RULE_PACKS = Object.freeze([
  ...ISSF_2026_25M_PISTOL_QUALIFICATION_RULE_PACKS,
  ...ISSF_2026_25M_PISTOL_FINAL_RULE_PACKS,
]);

/** The stage treatments coincide, but target failure has its own restart requirements and references. */
function withTargetFailure(
  recovery: QualificationTimedTargetRecoveryCapability,
): QualificationTimedTargetRecoveryCapability {
  return {
    ...recovery,
    targetFailure: {
      extraSightingSeriesShots: 5,
      minimumPauseAfterSightingSeconds: 60,
      ruleReferences: ['8.10.1(c)', '8.10.2'],
      stages: recovery.interruption.stages.map((stage) => ({
        stageId: stage.stageId,
        seriesRecovery: stage.seriesRecovery,
        ruleReference: stage.seriesRecovery.treatment === 'ANNUL_AND_REPEAT' ? '8.10.1(e)' : '8.10.1(d), 8.9.4.6',
      })),
    },
  };
}
