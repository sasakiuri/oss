import type { QualificationMalfunctionCaseDto } from '@/shared/ipc/contracts';
export const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
export const EVENT_ID = '22222222-2222-4222-8222-222222222222';
export const PARTICIPANT_ID = '33333333-3333-4333-8333-333333333333';
export const LANE_ID = '44444444-4444-4444-8444-444444444444';
export const SESSION_ID = '55555555-5555-4555-8555-555555555555';
export const FIRST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

type Policy = QualificationMalfunctionCaseDto['policySnapshot'];
export function policy(overrides: Partial<Policy> = {}): Policy {
  return {
    determinationAuthority: 'RANGE_OFFICER',
    causes: [
      { code: 'AMMUNITION', classification: 'ALLOWABLE', label: 'Ammunition failure', ruleReference: '8.9.1' },
      { code: 'SPRING', classification: 'ALLOWABLE', label: 'Broken spring', ruleReference: '8.9.2' },
      { code: 'ATHLETE', classification: 'NON_ALLOWABLE', label: 'Athlete error', ruleReference: '8.9.3' },
    ],
    repair: {
      maximumSeconds: 900,
      juryMayExtend: true,
      completionScheduling: 'WITHIN_ORIGINAL_COMPETITION_TIME',
      replacement: { sameTypeAndCalibreRequired: true, targetedTestingRequired: true },
      additionalSighting: { policy: 'JURY_MAY_ALLOW', shots: null },
      ruleReferences: ['8.9.4'],
    },
    nonAllowableTreatment: {
      unfiredShots: 'MISS',
      refirePermitted: false,
      completionPermitted: false,
      ruleReference: '8.9.5',
    },
    stages: [
      {
        stageId: 'STAGE_1',
        allowableTreatment: {
          type: 'COMPLETE_REMAINING_SHOTS',
          execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 10 },
          scoreCombination: 'NORMAL_SERIES',
          incidentForm: 'IR',
        },
        ruleReference: '8.9.4.1',
      },
      {
        stageId: 'STAGE_2',
        allowableTreatment: {
          type: 'REPEAT_FULL_SERIES',
          shots: 5,
          scoreCombination: 'LOWEST_PER_TARGET',
          scoreCount: 5,
          secondMalfunction: 'ZERO_FILL_ROW_WITH_MOST_RECORDED_SHOTS',
          incidentForm: 'RFPM',
        },
        ruleReference: '8.9.4.5',
      },
      { stageId: 'STAGE_3', allowableTreatment: { type: 'CONTINUE_WITHIN_ORIGINAL_TIME' }, ruleReference: '8.9.4.2' },
    ],
    documentation: {
      incidentRecords: ['RANGE_INCIDENT_REPORT', 'RFPM'],
      selection: 'ONE_OF',
      rangeRegisterRequired: true,
      ruleReferences: ['6.14.6'],
    },
    ruleReferences: ['8.9.1', '8.9.4'],
    ...overrides,
  };
}

export function malfunctionCase(
  overrides: Partial<QualificationMalfunctionCaseDto> = {},
): QualificationMalfunctionCaseDto {
  return {
    id: FIRST_ID,
    competitionId: COMPETITION_ID,
    eventId: EVENT_ID,
    competitionTypeId: 'RFPM',
    rulePackIdentity: null,
    policySnapshot: policy(),
    participantId: PARTICIPANT_ID,
    participantNameSnapshot: 'Athlete A',
    startNumberSnapshot: '101',
    laneId: LANE_ID,
    laneChannelSnapshot: 7,
    relayNumberSnapshot: 2,
    reportSource: 'DIRECTOR_MANUAL',
    sourceSignalId: null,
    claimMode: 'CLAIM',
    phase: 'MATCH',
    stageId: 'STAGE_1',
    stageIndex: 1,
    seriesIndex: 3,
    seriesShotLimit: 10,
    recordedShots: 2,
    timedTargetProgramId: null,
    exposureIndex: null,
    laneSessionId: SESSION_ID,
    laneSnapshotCapturedAt: null,
    exceptionalMatchPart: null,
    existingClaimsInScope: 0,
    existingClaimsInPart: null,
    claimAssessment: { allowed: true, maximumInScope: 1, maximumInExceptionalPart: null, reason: 'AVAILABLE' },
    summary: 'Projectile lodged.',
    openedBy: 'RO A',
    occurredAt: '2026-09-04T01:00:00.000Z',
    createdAt: '2026-09-04T01:00:00.000Z',
    status: 'OPEN',
    entries: [],
    ...overrides,
  };
}
