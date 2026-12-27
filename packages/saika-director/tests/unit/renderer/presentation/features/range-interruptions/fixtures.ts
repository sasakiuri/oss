import type {
  QualificationRecoveryExecutionDto,
  QualificationRecoverySettlementDto,
  RangeInterruptionCaseDto,
} from '@/shared/ipc/contracts';

export const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
export const INTERRUPTION_ID = '33333333-3333-4333-8333-333333333333';
export const LANE_ID = '44444444-4444-4444-8444-444444444444';
export const DECISION_ID = '55555555-5555-4555-8555-555555555555';
export const RUN_ID = '66666666-6666-4666-8666-666666666666';

export function fixture(overrides: Partial<RangeInterruptionCaseDto> = {}): RangeInterruptionCaseDto {
  return {
    id: INTERRUPTION_ID,
    cause: 'ATHLETE_NON_FAULT',
    phase: 'MATCH',
    startedAt: '2026-08-31T01:00:00.000Z',
    remainingSecondsAtStart: 240,
    laneId: LANE_ID,
    firingPointNumber: 12,
    athleteName: 'Alex Athlete',
    summary: 'Athlete stopped through no fault',
    details: 'The target carrier blocked the athlete.',
    openedBy: 'Range Officer A',
    createdAt: '2026-08-31T01:00:01.000Z',
    scopes: [
      {
        id: '55555555-5555-4555-8555-555555555555',
        caseId: INTERRUPTION_ID,
        scopeType: 'COMPETITION',
        scopeId: COMPETITION_ID,
        linkedBy: 'Range Officer A',
        note: 'Linked when opened',
        linkedAt: '2026-08-31T01:00:01.000Z',
      },
    ],
    entries: [],
    targetRecoveryAssessments: [],
    commandBatches: [],
    qualificationTimedTargetContext: null,
    qualificationTimedTargetRecoveryDecisions: [],
    qualificationRecoveryExecutions: [],
    qualificationRecoverySettlements: [],
    status: 'OPEN',
    dataHoldActive: true,
    recommendation: null,
    ...overrides,
  };
}

export function qualificationFixture(
  executionStatus?: QualificationRecoveryExecutionDto['status'],
): RangeInterruptionCaseDto {
  const seriesRecovery = {
    treatment: 'COMPLETE_REMAINING_SHOTS' as const,
    shotsToFire: 3,
    execution: { mode: 'SECONDS_PER_SHOT' as const, secondsPerShot: 48, totalSeconds: 144 },
  };
  const recommendation = {
    type: 'QUALIFICATION_TIMED_TARGET' as const,
    interruptionSeconds: 901,
    stageId: 'PRECISION_STAGE',
    extraSighting: { required: true, shots: 5 },
    seriesRecovery,
    ruleReferences: ['8.8.1(a)', '8.8.1(c-d)'],
    explanation: 'Complete the three remaining shots.',
  };
  const decision = {
    id: DECISION_ID,
    caseId: INTERRUPTION_ID,
    supersedesDecisionId: null,
    recommendation,
    authorizedRecovery: { extraSightingSeriesShots: 5, seriesRecovery },
    followsRecommendation: true,
    statement: 'The Jury authorizes the recommended recovery.',
    officialName: 'Jury Member A',
    incidentReportReference: 'RIR-25M-001',
    ruleReference: '8.8.1(a); 8.8.1(c-d)',
    decidedAt: '2026-08-31T01:15:05.000Z',
    recordedAt: '2026-08-31T01:15:05.000Z',
  };
  const execution: QualificationRecoveryExecutionDto | null = executionStatus
    ? {
        runId: RUN_ID,
        caseId: INTERRUPTION_ID,
        decisionId: DECISION_ID,
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
        phase: 'SERIES_RECOVERY',
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
        expectedSeriesShotLimit: 5,
        expectedRecordedShots: 2,
        authorization: { phase: 'SERIES_RECOVERY', seriesRecovery },
        officialName: 'Jury Member A',
        decisionRuleReference: '8.8.1(a); 8.8.1(c-d)',
        decidedAt: '2026-08-31T01:15:05.000Z',
        requestedAt: '2026-08-31T01:16:00.000Z',
        status: executionStatus,
        latestLaneState: null,
        shots: [],
        priorRequest: null,
        latestError: null,
      }
    : null;
  return fixture({
    status: 'ENDED',
    qualificationTimedTargetContext: {
      competitionTypeId: 'P25',
      rulePack: {
        id: 'ISSF:2026:P25:QUALIFICATION',
        schemaVersion: 1,
        fingerprintSha256: 'a'.repeat(64),
      },
      stageId: 'PRECISION_STAGE',
      stageIndex: 1,
      seriesIndex: 0,
      timedTargetProgramId: 'P25_MATCH_PRECISION_240',
      seriesShotLimit: 5,
      recordedShots: 2,
      seriesComplete: false,
      laneSnapshotCapturedAt: '2026-08-31T01:00:01.000Z',
    },
    recommendation,
    qualificationTimedTargetRecoveryDecisions: [decision],
    qualificationRecoveryExecutions: execution ? [execution] : [],
  });
}

export function retainSeriesFixture(
  settlementStatus?: QualificationRecoverySettlementDto['status'],
): RangeInterruptionCaseDto {
  const seriesRecovery = {
    treatment: 'KEEP_RECORDED_SERIES' as const,
    shotsToFire: 0 as const,
    execution: null,
  };
  const recommendation = {
    type: 'QUALIFICATION_TIMED_TARGET' as const,
    interruptionSeconds: 60,
    stageId: 'PRECISION_STAGE',
    extraSighting: { required: false, shots: 0 },
    seriesRecovery,
    ruleReferences: ['8.8.1(c-d)'],
    explanation: 'Retain the completed and recorded series.',
  };
  const decision = {
    id: DECISION_ID,
    caseId: INTERRUPTION_ID,
    supersedesDecisionId: null,
    recommendation,
    authorizedRecovery: { extraSightingSeriesShots: 0, seriesRecovery },
    followsRecommendation: true,
    statement: 'The Jury retains the full recorded series.',
    officialName: 'Jury Member A',
    incidentReportReference: 'RIR-25M-KEEP-001',
    ruleReference: '8.8.1(c-d)',
    decidedAt: '2026-08-31T01:02:00.000Z',
    recordedAt: '2026-08-31T01:02:00.000Z',
  };
  const settlement: QualificationRecoverySettlementDto | null = settlementStatus
    ? {
        settlementId: '77777777-7777-4777-8777-777777777777',
        caseId: INTERRUPTION_ID,
        decisionId: DECISION_ID,
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
        treatment: 'KEEP_RECORDED_SERIES',
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
        expectedSeriesShotLimit: 5,
        expectedRecordedShots: 5,
        decisionOfficialName: 'Jury Member A',
        decisionRuleReference: '8.8.1(c-d)',
        decidedAt: '2026-08-31T01:02:00.000Z',
        appliedBy: 'Jury Member B',
        statement: 'The full recorded series was checked and retained.',
        appliedAt: '2026-08-31T01:03:00.000Z',
        requestedAt: '2026-08-31T01:03:00.000Z',
        status: settlementStatus,
        latestError: null,
      }
    : null;
  return fixture({
    status: 'ENDED',
    qualificationTimedTargetContext: {
      competitionTypeId: 'P25',
      rulePack: {
        id: 'ISSF:2026:P25:QUALIFICATION',
        schemaVersion: 1,
        fingerprintSha256: 'a'.repeat(64),
      },
      stageId: 'PRECISION_STAGE',
      stageIndex: 1,
      seriesIndex: 0,
      timedTargetProgramId: 'P25_MATCH_PRECISION_240',
      seriesShotLimit: 5,
      recordedShots: 5,
      seriesComplete: false,
      laneSnapshotCapturedAt: '2026-08-31T01:00:01.000Z',
    },
    recommendation,
    qualificationTimedTargetRecoveryDecisions: [decision],
    qualificationRecoverySettlements: settlement ? [settlement] : [],
  });
}
