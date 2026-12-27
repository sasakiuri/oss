import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RangeInterruptionsPanel } from '@/renderer/presentation/features/range-interruptions';
import type {
  QualificationRecoveryExecutionDto,
  QualificationRecoverySettlementDto,
  RangeInterruptionCaseDto,
} from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const INTERRUPTION_ID = '33333333-3333-4333-8333-333333333333';
const LANE_ID = '44444444-4444-4444-8444-444444444444';
const DECISION_ID = '55555555-5555-4555-8555-555555555555';
const RUN_ID = '66666666-6666-4666-8666-666666666666';

import { rangeInterruptionsService } from '@/renderer/services';
vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const {
  listAll,
  listByScope,
  create,
  linkScope,
  appendEntry,
  recordTargetRecovery,
  recordQualificationTimedTargetRecoveryDecision,
  startQualificationRecoveryExecution,
  cancelQualificationRecoveryExecution,
  adjudicateQualificationRecoveryExecution,
  applyQualificationRecoverySettlement,
  applyLaneCommand,
  applyRangeCommand,
} = vi.mocked(rangeInterruptionsService);
function qualificationFixture(executionStatus?: QualificationRecoveryExecutionDto['status']): RangeInterruptionCaseDto {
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

function retainSeriesFixture(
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

describe('RangeInterruptionsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listByScope.mockResolvedValue(ok([fixture()]));
    listAll.mockResolvedValue(ok([fixture()]));
    create.mockResolvedValue(ok(fixture()));
    linkScope.mockResolvedValue(ok(fixture()));
    appendEntry.mockResolvedValue(ok(fixture()));
    recordTargetRecovery.mockResolvedValue(ok(fixture()));
    recordQualificationTimedTargetRecoveryDecision.mockResolvedValue(ok(fixture()));
    startQualificationRecoveryExecution.mockResolvedValue(ok(qualificationFixture('ACCEPTED')));
    cancelQualificationRecoveryExecution.mockResolvedValue(ok(qualificationFixture('CANCELLED')));
    adjudicateQualificationRecoveryExecution.mockResolvedValue(ok(qualificationFixture('ADJUDICATED')));
    applyQualificationRecoverySettlement.mockResolvedValue(ok(retainSeriesFixture('APPLIED')));
    applyLaneCommand.mockResolvedValue(ok(fixture()));
  });

  it.each([
    ['OPEN', [], ['Apply Lane STOP', 'End interruption', 'Record action'], ['Note', 'Void record']],
    [
      'ENDED',
      ['ENDED'],
      ['Record official grant', 'Record action'],
      ['Note', 'Close record and release hold', 'Void record'],
    ],
    [
      'GRANTED',
      ['ENDED', 'TIME_GRANTED'],
      ['Record official grant', 'Apply Lane resume', 'Record action'],
      ['Note', 'Close record and release hold', 'Void record'],
    ],
    [
      'RESUMED',
      ['ENDED', 'TIME_GRANTED', 'RESUME_APPLIED'],
      ['Resume MATCH fire', 'Record action'],
      ['Note', 'Close record and release hold', 'Void record'],
    ],
    [
      'CLOSED',
      ['ENDED', 'TIME_GRANTED', 'RESUME_APPLIED', 'CLOSED'],
      ['Record action'],
      ['Reopen record and reinstate hold', 'Void record'],
    ],
  ] as const)(
    'offers the Lane actions and audit entries of a %s interruption',
    async (status, types, actions, entries) => {
      listByScope.mockResolvedValue(ok([fixture({ status, entries: types.map(entry) })]));
      render(
        <RangeInterruptionsPanel
          primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
          competitionId={COMPETITION_ID}
          lanes={[{ laneId: LANE_ID, label: 'Firing point 12', firingPointNumber: 12 }]}
        />,
      );

      fireEvent.click(await screen.findByRole('button', { name: 'Record action' }));
      const offered = screen
        .getAllByRole('button')
        .map((button) => button.textContent?.trim())
        .filter((name) =>
          [
            'Apply Lane STOP',
            'End interruption',
            'Record official grant',
            'Apply Lane resume',
            'Resume MATCH fire',
            'Record action',
          ].includes(name ?? ''),
        );
      expect(offered).toEqual(actions);
      const select = screen.getByLabelText('Action') as HTMLSelectElement;
      expect([...select.options].map((option) => option.textContent)).toEqual(entries);
    },
  );

  it('opens an append-only record without implicitly stopping a Lane', async () => {
    listByScope.mockResolvedValueOnce(ok([]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        additionalScopes={[{ scopeType: 'EVENT', scopeId: EVENT_ID }]}
        competitionId={COMPETITION_ID}
        defaultLaneId={LANE_ID}
        defaultRemainingSeconds={240}
        lanes={[{ laneId: LANE_ID, label: 'Firing point 12', firingPointNumber: 12 }]}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Open record' }));
    const cause = screen.getByLabelText<HTMLSelectElement>('Cause');
    expect(Array.from(cause.options, (option) => [option.value, option.text])).toEqual([
      ['ATHLETE_NON_FAULT', 'Athlete interruption — no fault'],
      ['ALL_TARGET_FAILURE', 'All targets failed'],
      ['SINGLE_TARGET_FAILURE', 'Single target failed'],
      ['FIRING_POINT_MOVE', 'Moved to another firing point'],
      ['OTHER', 'Other / manual review'],
    ]);
    fireEvent.change(cause, { target: { value: 'SINGLE_TARGET_FAILURE' } });
    expect(screen.getByText('ISSF 6.10.9.2')).toBeVisible();
    fireEvent.change(cause, { target: { value: 'ATHLETE_NON_FAULT' } });
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Target carrier interruption' } });
    fireEvent.change(screen.getByLabelText('Observed facts'), { target: { value: 'Carrier stopped.' } });
    fireEvent.change(screen.getByLabelText('Opened by'), { target: { value: 'Officer B' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Open record' }).at(-1)!);

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          scopes: [
            { scopeType: 'COMPETITION', scopeId: COMPETITION_ID },
            { scopeType: 'EVENT', scopeId: EVENT_ID },
          ],
          laneId: LANE_ID,
          firingPointNumber: 12,
          remainingSecondsAtStart: 240,
          summary: 'Target carrier interruption',
        }),
      ),
    );
    expect(applyLaneCommand).not.toHaveBeenCalled();
  });

  it('captures the current Lane series for a 25m Qualification policy snapshot', async () => {
    listByScope.mockResolvedValueOnce(ok([]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
        qualificationTimedTargetCompetitionTypeId="P25"
        defaultLaneId={LANE_ID}
        lanes={[
          {
            laneId: LANE_ID,
            label: 'Firing point 12',
            firingPointNumber: 12,
            seriesSnapshot: {
              stageIndex: 1,
              seriesIndex: 0,
              recordedShots: 2,
              maxShots: 5,
              seriesComplete: false,
              capturedAt: '2026-08-31T01:00:01.000Z',
            },
          },
        ]}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Open record' }));
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: '25m series interruption' } });
    fireEvent.change(screen.getByLabelText('Observed facts'), { target: { value: 'Two shots were recorded.' } });
    fireEvent.change(screen.getByLabelText('Opened by'), { target: { value: 'Officer B' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Open record' }).at(-1)!);

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          qualificationTimedTargetContext: {
            competitionTypeId: 'P25',
            stageIndex: 1,
            seriesIndex: 0,
            recordedShots: 2,
            seriesComplete: false,
            laneSnapshotCapturedAt: '2026-08-31T01:00:01.000Z',
          },
        }),
      ),
    );
  });

  it('keeps the recommendation separate from an explicitly confirmed official grant', async () => {
    const ended = fixture({
      status: 'ENDED',
      entries: [
        {
          id: '77777777-7777-4777-8777-777777777777',
          caseId: INTERRUPTION_ID,
          type: 'ENDED',
          occurredAt: '2026-08-31T01:06:00.000Z',
          statement: 'Interruption ended.',
          officialName: 'Officer A',
          ruleReference: 'ISSF 6.11.3',
          lostTimeSeconds: 360,
          extensionSeconds: null,
          authorizedRemainingSeconds: null,
          unlimitedSightingShots: null,
          incidentReportReference: null,
          commandId: null,
          recordedAt: '2026-08-31T01:06:00.000Z',
        },
      ],
      recommendation: {
        type: 'MATCH_TIME',
        basis: 'SIGHTING_AND_FIVE_MINUTES',
        lostTimeSeconds: 360,
        baseRemainingSeconds: 240,
        suggestedAdditionalSeconds: 360,
        suggestedAuthorizedRemainingSeconds: 600,
        unlimitedSightingShots: true,
        ruleReferences: 'ISSF 6.11.3.1-2',
        explanation: 'Recommendation only.',
      },
    });
    listByScope.mockResolvedValue(ok([ended]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    expect(await screen.findByText(/not yet an authorization/i)).toBeInTheDocument();
    expect(appendEntry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Record official grant' }));
    expect(screen.getByLabelText('Decision statement')).toHaveAttribute('rows', '2');
    expect(screen.getByLabelText('Rule reference')).toHaveValue('ISSF 6.11.3.1-2');
    fireEvent.change(screen.getByLabelText('Rule reference'), { target: { value: 'ISSF 6.11.3.1' } });
    fireEvent.change(screen.getByLabelText('Range Incident Report reference'), { target: { value: 'RIR-42' } });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Jury Member C' } });
    fireEvent.change(screen.getByLabelText('Decision statement'), {
      target: { value: 'The Jury grants the recorded remedy.' },
    });
    fireEvent.click(screen.getByLabelText(/I confirm this is an official grant/i));
    fireEvent.click(screen.getAllByRole('button', { name: 'Record official grant' }).at(-1)!);

    await waitFor(() =>
      expect(appendEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          caseId: INTERRUPTION_ID,
          type: 'TIME_GRANTED',
          extensionSeconds: 360,
          authorizedRemainingSeconds: 600,
          unlimitedSightingShots: true,
          incidentReportReference: 'RIR-42',
          officialName: 'Jury Member C',
          statement: 'The Jury grants the recorded remedy.',
          ruleReference: 'ISSF 6.11.3.1',
        }),
      ),
    );
  });

  it.each([
    ['GRANTED', 'RESUME', 'Apply Lane resume', 'Resume Lane timer', 'Lane'],
    ['RESUMED', 'MATCH_RESUME', 'Resume MATCH fire', 'Resume MATCH', 'Lane'],
    ['GRANTED', 'RESUME', 'Apply range resume', 'Resume range timers', 'range'],
    ['RESUMED', 'MATCH_RESUME', 'Resume MATCH fire', 'Resume range MATCH', 'range'],
  ] as const)('routes %s → %s via %s to %s (%s)', async (status, operation, button, submit, target) => {
    const entries = [entry('ENDED', 0), entry('TIME_GRANTED', 1)];
    if (status === 'RESUMED') entries.push(entry('RESUME_APPLIED', 2));
    const current = fixture({ status, laneId: target === 'Lane' ? LANE_ID : null, entries });
    listByScope.mockResolvedValue(ok([current]));
    applyRangeCommand.mockResolvedValue(ok(current));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
        lanes={[{ laneId: LANE_ID, label: 'Firing point 12', firingPointNumber: 12 }]}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: button }));
    const official = screen.getByRole('textbox', { name: 'Official name' });
    expect(official).toHaveValue('Officer A');
    fireEvent.change(official, { target: { value: 'Retry official' } });
    fireEvent.click(screen.getByRole('button', { name: submit }));
    const payload = {
      caseId: INTERRUPTION_ID,
      competitionId: COMPETITION_ID,
      operation,
      officialName: 'Retry official',
    };
    const lane = target === 'Lane';
    expect(applyLaneCommand.mock.calls).toEqual(lane ? [[payload]] : []);
    expect(applyRangeCommand.mock.calls).toEqual(lane ? [] : [[{ ...payload, targetLaneIds: [LANE_ID] }]]);
    await waitFor(() => expect(screen.queryByRole('button', { name: submit })).toBeNull());
  });

  it('previews the latest grant even when a later note follows it', async () => {
    const replacement = {
      ...entry('TIME_GRANTED', 2),
      authorizedRemainingSeconds: 89,
      unlimitedSightingShots: false,
      officialName: 'Officer B',
    };
    listByScope.mockResolvedValue(
      ok([
        fixture({
          status: 'GRANTED',
          entries: [entry('ENDED', 0), entry('TIME_GRANTED', 1), replacement, entry('NOTE', 3)],
        }),
      ]),
    );
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Apply Lane resume' }));
    expect(screen.getByText(/Resume with 1:29 in MATCH mode/)).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Official name' })).toHaveValue('Officer B');
    expect(applyLaneCommand).not.toHaveBeenCalled();
  });

  it.each([0, null])('keeps Lane resume disabled for %s authorized seconds', async (authorizedRemainingSeconds) => {
    const grant = { ...entry('TIME_GRANTED', 1), authorizedRemainingSeconds };
    listByScope.mockResolvedValue(ok([fixture({ status: 'GRANTED', entries: [entry('ENDED', 0), grant] })]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Apply Lane resume' })).toBeDisabled();
  });

  it.each([
    [INTERRUPTION_ID, 'PAUSED', false],
    [INTERRUPTION_ID, 'RUNNING_MATCH', true],
    ['another-case', 'PAUSED', true],
  ] as const)(
    'checks the matching Lane interruption before closing (%s, %s)',
    async (interruptionId, status, ready) => {
      listByScope.mockResolvedValue(ok([fixture({ status: 'ENDED', entries: [entry('ENDED', 0)] })]));
      render(
        <RangeInterruptionsPanel
          primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
          competitionId={COMPETITION_ID}
          lanes={[
            { laneId: LANE_ID, label: 'Lane 12', firingPointNumber: 12, interruption: { interruptionId, status } },
          ]}
        />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Record action' }));
      expect(Boolean(screen.queryByRole('option', { name: 'Close record and release hold' }))).toBe(ready);
      expect(Boolean(screen.queryByText(/Complete the Lane resume sequence/))).toBe(!ready);
    },
  );

  it.each([
    ['an empty range', () => fixture({ laneId: null })],
    ['a stopped Lane', () => fixture({ entries: [entry('PAUSE_APPLIED', 0)] })],
  ] as const)('keeps the record editable without offering STOP for %s', async (_label, makeCase) => {
    listByScope.mockResolvedValue(ok([makeCase()]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );
    expect(await screen.findByRole('button', { name: 'End interruption' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Apply .* STOP/ })).toBeNull();
  });

  it('drops the resume preview when the refreshed record no longer has a grant', async () => {
    listByScope.mockResolvedValue(ok([fixture({ status: 'GRANTED', entries: [entry('TIME_GRANTED', 0)] })]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Apply Lane resume' }));
    expect(screen.getByRole('button', { name: 'Resume Lane timer' })).toBeVisible();
    listByScope.mockResolvedValue(ok([fixture({ status: 'ENDED' })]));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('button', { name: 'Record official grant' });
    expect(screen.queryByRole('button', { name: 'Resume Lane timer' })).toBeNull();
    expect(applyLaneCommand).not.toHaveBeenCalled();
  });

  it('counts incomplete Lanes on a range STOP retry but sends the original set', async () => {
    const targetLaneIds = [LANE_ID, 'other'];
    const now = '2026-08-31T01:06:00.000Z';
    const current = fixture({
      laneId: null,
      commandBatches: [
        {
          id: crypto.randomUUID(),
          caseId: INTERRUPTION_ID,
          competitionId: COMPETITION_ID,
          operation: 'PAUSE',
          targetLaneIds,
          success: false,
          officialName: 'Officer A',
          occurredAt: now,
          recordedAt: now,
          outcomes: targetLaneIds.map((laneId) => ({
            commandId: crypto.randomUUID(),
            action: 'pause-timer',
            laneId,
            status: laneId === LANE_ID ? 'done' : 'timeout',
            errorCode: null,
            errorMessage: null,
            acknowledgedAt: laneId === LANE_ID ? now : null,
          })),
        },
      ],
    });
    listByScope.mockResolvedValue(ok([current]));
    applyRangeCommand.mockResolvedValue(ok(current));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
        lanes={[{ laneId: LANE_ID, label: 'Firing point 12', firingPointNumber: 12 }]}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Apply range STOP' }));
    expect(screen.getByText(/Send independent STOP commands to 1 Lane/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Send range STOP' }));
    expect(applyRangeCommand).toHaveBeenCalledExactlyOnceWith({
      caseId: INTERRUPTION_ID,
      competitionId: COMPETITION_ID,
      operation: 'PAUSE',
      targetLaneIds,
      officialName: 'Range Officer A',
    });
    expect(applyLaneCommand).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Send range STOP' })).toBeNull());
  });

  it('sends a Lane STOP through the interruption record, which keeps the acknowledged command', async () => {
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
        lanes={[{ laneId: LANE_ID, label: 'Firing point 12', firingPointNumber: 12 }]}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Apply Lane STOP' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send STOP' }));

    await waitFor(() =>
      expect(applyLaneCommand).toHaveBeenCalledWith({
        caseId: INTERRUPTION_ID,
        competitionId: COMPETITION_ID,
        operation: 'PAUSE',
        officialName: 'Range Officer A',
      }),
    );
    expect(appendEntry).not.toHaveBeenCalled();
  });

  it('records a 25m official decision separately from the recommendation and Lane', async () => {
    const ended = fixture({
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
      recommendation: {
        type: 'QUALIFICATION_TIMED_TARGET',
        interruptionSeconds: 901,
        stageId: 'PRECISION_STAGE',
        extraSighting: { required: true, shots: 5 },
        seriesRecovery: {
          treatment: 'COMPLETE_REMAINING_SHOTS',
          shotsToFire: 3,
          execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 48, totalSeconds: 144 },
        },
        ruleReferences: ['8.8.1(a)', '8.8.1(c-d)'],
        explanation: 'Complete the three remaining shots.',
      },
    });
    listByScope.mockResolvedValue(ok([ended]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    expect(await screen.findByText(/not an authorization/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Record official recovery decision' }));
    expect(screen.getByLabelText('Decision statement')).toHaveAttribute('rows', '3');
    expect(screen.getByLabelText('Rule reference')).toHaveValue('8.8.1(a); 8.8.1(c-d)');
    expect(screen.getByLabelText('Seconds per shot')).toHaveValue(48);
    fireEvent.change(screen.getByLabelText('Seconds per shot'), { target: { value: '49' } });
    fireEvent.change(screen.getByLabelText('Range Incident Report reference'), { target: { value: 'RIR-25M-001' } });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Jury Member C' } });
    fireEvent.change(screen.getByLabelText('Decision statement'), {
      target: { value: 'The Jury authorizes adjusted timing.' },
    });
    fireEvent.click(screen.getByLabelText(/I confirm this is an official recovery decision/i));
    fireEvent.click(screen.getByRole('button', { name: 'Record recovery decision' }));

    await waitFor(() =>
      expect(recordQualificationTimedTargetRecoveryDecision).toHaveBeenCalledWith(
        expect.objectContaining({
          caseId: INTERRUPTION_ID,
          authorizedRecovery: {
            extraSightingSeriesShots: 5,
            seriesRecovery: {
              treatment: 'COMPLETE_REMAINING_SHOTS',
              shotsToFire: 3,
              execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 49, totalSeconds: 147 },
            },
          },
          incidentReportReference: 'RIR-25M-001',
          officialName: 'Jury Member C',
          statement: 'The Jury authorizes adjusted timing.',
          ruleReference: '8.8.1(a); 8.8.1(c-d)',
        }),
      ),
    );
    expect(applyLaneCommand).not.toHaveBeenCalled();
  });

  it.each([
    { treatment: 'KEEP_RECORDED_SERIES', shotsToFire: 0, execution: null },
    { treatment: 'ANNUL_AND_REPEAT', shotsToFire: 5, execution: { mode: 'SAME_TIMED_TARGET_PROGRAM' } },
    { treatment: 'COMPLETE_REMAINING_SHOTS', shotsToFire: 2, execution: { mode: 'FIRST_EXPOSURE_OF_NEXT_SERIES' } },
  ])('supersedes the previous decision using only the timing required by $treatment', async (seriesRecovery) => {
    const previous = qualificationFixture();
    previous.qualificationTimedTargetRecoveryDecisions[0]!.authorizedRecovery.minimumPauseAfterSightingSeconds = 12;
    listByScope.mockResolvedValue(ok([previous]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Supersede recovery decision' }));
    expect(screen.getByRole('button', { name: 'Supersede decision' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Series treatment'), { target: { value: seriesRecovery.treatment } });
    if (seriesRecovery.shotsToFire) {
      fireEvent.change(screen.getByLabelText('Authorized recovery shots'), {
        target: { value: String(seriesRecovery.shotsToFire) },
      });
    }
    if (seriesRecovery.treatment === 'COMPLETE_REMAINING_SHOTS') {
      fireEvent.change(screen.getByLabelText('Completion timing'), {
        target: { value: 'FIRST_EXPOSURE_OF_NEXT_SERIES' },
      });
    }
    expect(screen.getByLabelText('Pause after sighting (seconds)')).toHaveValue(12);
    fireEvent.change(screen.getByLabelText('Pause after sighting (seconds)'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Extra sighting series shots'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Range Incident Report reference'), { target: { value: 'RIR-25M-002' } });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Jury Member C' } });
    fireEvent.change(screen.getByLabelText('Decision statement'), { target: { value: 'Revised by the Jury.' } });
    fireEvent.click(screen.getByLabelText(/I confirm this is an official recovery decision/i));
    fireEvent.click(screen.getByRole('button', { name: 'Supersede decision' }));

    await waitFor(() =>
      expect(recordQualificationTimedTargetRecoveryDecision).toHaveBeenCalledWith(
        expect.objectContaining({
          caseId: INTERRUPTION_ID,
          supersedesDecisionId: DECISION_ID,
          authorizedRecovery: { extraSightingSeriesShots: 0, minimumPauseAfterSightingSeconds: 0, seriesRecovery },
        }),
      ),
    );
    expect(applyLaneCommand).not.toHaveBeenCalled();
  });

  it('starts an authorized series recovery only after a separate firing confirmation', async () => {
    listByScope.mockResolvedValue(ok([qualificationFixture()]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Start series recovery' }));
    expect(startQualificationRecoveryExecution).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/I confirm the Lane is paused, clear and ready/i));
    fireEvent.click(screen.getByRole('button', { name: 'Start competition series recovery' }));

    await waitFor(() =>
      expect(startQualificationRecoveryExecution).toHaveBeenCalledWith({
        caseId: INTERRUPTION_ID,
        decisionId: DECISION_ID,
        competitionId: COMPETITION_ID,
        phase: 'SERIES_RECOVERY',
      }),
    );
    expect(applyLaneCommand).not.toHaveBeenCalled();
  });

  it('cancels an active recovery through the high-level interruption workflow', async () => {
    listByScope.mockResolvedValue(ok([qualificationFixture('RUNNING')]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel run' }));
    fireEvent.change(screen.getByLabelText('Cancellation reason'), {
      target: { value: 'The Jury withdrew the firing authorization.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recovery run' }));

    await waitFor(() =>
      expect(cancelQualificationRecoveryExecution).toHaveBeenCalledWith({
        caseId: INTERRUPTION_ID,
        runId: RUN_ID,
        reason: 'The Jury withdrew the firing authorization.',
      }),
    );
  });

  it('keeps score application separate and requires an explicit evidence confirmation', async () => {
    listByScope.mockResolvedValue(ok([qualificationFixture('COMPLETED')]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Review and apply score' }));
    expect(screen.getByText(/3 authorized but unfired shot\(s\) will be recorded as misses/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Adjudicating official'), { target: { value: 'Jury Member B' } });
    fireEvent.change(screen.getByLabelText('Adjudication statement'), {
      target: { value: 'The completed Lane evidence was checked and may be scored.' },
    });
    expect(adjudicateQualificationRecoveryExecution).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/authorize this MATCH score change/i));
    fireEvent.click(screen.getByRole('button', { name: 'Apply recovery score' }));

    await waitFor(() =>
      expect(adjudicateQualificationRecoveryExecution).toHaveBeenCalledWith({
        caseId: INTERRUPTION_ID,
        runId: RUN_ID,
        appliedBy: 'Jury Member B',
        statement: 'The completed Lane evidence was checked and may be scored.',
      }),
    );
  });

  it('offers record closure only after the authorized series recovery is adjudicated', async () => {
    listByScope.mockResolvedValue(ok([qualificationFixture('ADJUDICATED')]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Supersede recovery decision' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Record action' }));

    expect(screen.getByRole('option', { name: 'Close record and release hold' })).toBeInTheDocument();
  });

  it('settles a fully recorded series explicitly without starting recovery firing', async () => {
    listByScope.mockResolvedValue(ok([retainSeriesFixture()]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    expect(await screen.findByText(/It does not fire recovery shots or change scores/i)).toBeInTheDocument();
    expect(screen.queryByText('No action required')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review and retain recorded series' }));
    fireEvent.change(screen.getByLabelText('Applying official'), { target: { value: 'Jury Member B' } });
    fireEvent.change(screen.getByLabelText('Settlement statement'), {
      target: { value: 'The full recorded series was checked and retained.' },
    });
    expect(applyQualificationRecoverySettlement).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/confirm the full recorded series/i));
    fireEvent.click(screen.getByRole('button', { name: 'Retain recorded series' }));

    await waitFor(() =>
      expect(applyQualificationRecoverySettlement).toHaveBeenCalledWith({
        caseId: INTERRUPTION_ID,
        decisionId: DECISION_ID,
        competitionId: COMPETITION_ID,
        appliedBy: 'Jury Member B',
        statement: 'The full recorded series was checked and retained.',
      }),
    );
    expect(startQualificationRecoveryExecution).not.toHaveBeenCalled();
    expect(adjudicateQualificationRecoveryExecution).not.toHaveBeenCalled();
  });

  it('offers closure for a retain-series decision only after Lane settlement is applied', async () => {
    listByScope.mockResolvedValue(ok([retainSeriesFixture('APPLIED')]));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Supersede recovery decision' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Record action' }));
    expect(screen.getByRole('option', { name: 'Close record and release hold' })).toBeInTheDocument();
  });

  it('shows a failed record creation and a failed scope link as the response message', async () => {
    create.mockResolvedValue(fail('The competition scope is closed'));
    linkScope.mockResolvedValue(fail('The event is already linked'));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        additionalScopes={[{ scopeType: 'EVENT', scopeId: EVENT_ID }]}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.change(await screen.findByLabelText('Linked by'), { target: { value: 'Officer B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Link scope' }));
    expect(await screen.findByText('The event is already linked')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open record' }));
    const cause = screen.getByLabelText<HTMLSelectElement>('Cause');
    expect(Array.from(cause.options, (option) => [option.value, option.text])).toEqual([
      ['ATHLETE_NON_FAULT', 'Athlete interruption — no fault'],
      ['ALL_TARGET_FAILURE', 'All targets failed'],
      ['SINGLE_TARGET_FAILURE', 'Single target failed'],
      ['FIRING_POINT_MOVE', 'Moved to another firing point'],
      ['OTHER', 'Other / manual review'],
    ]);
    fireEvent.change(cause, { target: { value: 'SINGLE_TARGET_FAILURE' } });
    expect(screen.getByText('ISSF 6.10.9.2')).toBeVisible();
    fireEvent.change(cause, { target: { value: 'ATHLETE_NON_FAULT' } });
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Target carrier interruption' } });
    fireEvent.change(screen.getByLabelText('Observed facts'), { target: { value: 'Carrier stopped.' } });
    fireEvent.change(screen.getByLabelText('Opened by'), { target: { value: 'Officer B' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Open record' }).at(-1)!);
    expect(await screen.findByText('The competition scope is closed')).toBeInTheDocument();
    expect(screen.queryByText('The event is already linked')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Summary')).toHaveValue('Target carrier interruption');
  });

  it('shows a failed Lane STOP as its message and keeps the form for a retry', async () => {
    applyLaneCommand.mockResolvedValueOnce(fail('Lane 12 is offline'));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
        lanes={[{ laneId: LANE_ID, label: 'Firing point 12', firingPointNumber: 12 }]}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Apply Lane STOP' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send STOP' }));
    expect(await screen.findByText('Lane 12 is offline')).toBeInTheDocument();

    applyLaneCommand.mockResolvedValueOnce(
      fail('The Lane command succeeded, but its audit entry could not be recorded: The ledger is read-only'),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send STOP' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Send STOP' }));
    expect(
      await screen.findByText(
        'The Lane command succeeded, but its audit entry could not be recorded: The ledger is read-only',
      ),
    ).toBeInTheDocument();
    expect(applyLaneCommand).toHaveBeenCalledTimes(2);
  });

  it('submits the displayed action when a lost reply removes CLOSED', async () => {
    listByScope.mockResolvedValue(ok([fixture({ status: 'ENDED' })]));
    appendEntry.mockResolvedValueOnce(fail('Reply lost'));
    render(<RangeInterruptionsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Record action' }));
    listByScope.mockResolvedValue(ok([fixture({ status: 'CLOSED' })]));
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'CLOSED' } });
    expect(screen.getByLabelText('Action')).toHaveValue('CLOSED');
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Official' } });
    fireEvent.change(screen.getByLabelText('Statement'), { target: { value: 'Original statement' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));
    await screen.findByText('Reply lost');
    await waitFor(() => expect(screen.getByLabelText('Action')).toHaveValue('REOPENED'));
    const statement = screen.getByLabelText<HTMLTextAreaElement>('Statement').value;
    const rule = screen.getByLabelText<HTMLInputElement>('Rule reference').value;

    fireEvent.change(screen.getByLabelText('Statement'), { target: { value: 'New statement' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));
    await waitFor(() => expect(appendEntry).toHaveBeenCalledTimes(2));
    expect(appendEntry).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'REOPENED', statement: 'New statement' }),
    );
    expect(statement).toBe('');
    expect(rule).toBe('');
  });

  it('closes the entry form when a lost reply reloads a void record', async () => {
    appendEntry.mockResolvedValueOnce(fail('Reply lost'));
    render(<RangeInterruptionsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Record action' }));
    listByScope.mockResolvedValue(ok([fixture({ status: 'VOID' })]));
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'VOID' } });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Official' } });
    fireEvent.change(screen.getByLabelText('Statement'), { target: { value: 'Duplicate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));
    expect(await screen.findByText('Reply lost')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Record action' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Append action' })).toBeNull();
  });

  it('shows failed end and audit entries as the response message and keeps the form open', async () => {
    appendEntry.mockResolvedValue(fail('The record is not open'));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'End interruption' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'End interruption' }).at(-1)!);
    expect(await screen.findByText('The record is not open')).toBeInTheDocument();
    expect(screen.getByLabelText('Ended at')).toBeInTheDocument();

    appendEntry.mockResolvedValue(fail('Statement rejected'));
    fireEvent.click(screen.getByRole('button', { name: 'Record action' }));
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Officer A' } });
    fireEvent.change(screen.getByLabelText('Statement'), { target: { value: 'Noted.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));
    expect(await screen.findByText('Statement rejected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Append action' })).toBeInTheDocument();
  });

  it('shows a failed time grant and a failed target recovery record as the response message', async () => {
    listByScope.mockResolvedValue(ok([fixture({ status: 'ENDED', cause: 'SINGLE_TARGET_FAILURE' })]));
    appendEntry.mockResolvedValue(fail('The grant exceeds the recorded lost time'));
    recordTargetRecovery.mockResolvedValue(fail('The reserve firing point is occupied'));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Record official grant' }));
    fireEvent.change(screen.getByLabelText('Range Incident Report reference'), { target: { value: 'RIR-42' } });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Jury Member C' } });
    fireEvent.change(screen.getByLabelText('Decision statement'), { target: { value: 'The Jury grants time.' } });
    fireEvent.click(screen.getByLabelText(/I confirm this is an official grant/i));
    fireEvent.click(screen.getAllByRole('button', { name: 'Record official grant' }).at(-1)!);
    expect(await screen.findByText('The grant exceeds the recorded lost time')).toBeInTheDocument();
    expect(screen.getByLabelText('Rule reference')).toHaveValue('ISSF 6.11.3');
    expect(screen.getByLabelText('Decision statement')).toHaveValue('The Jury grants time.');

    fireEvent.click(screen.getByRole('button', { name: 'Record target recovery' }));
    fireEvent.change(screen.getByLabelText('Observed recovery facts'), { target: { value: 'Target replaced.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record recovery facts' }));
    expect(await screen.findByText('The reserve firing point is occupied')).toBeInTheDocument();
  });

  it('shows a failed 25m decision and a failed recovery start as the response message', async () => {
    listByScope.mockResolvedValue(ok([qualificationFixture()]));
    recordQualificationTimedTargetRecoveryDecision.mockResolvedValue(fail('The decision was superseded'));
    startQualificationRecoveryExecution.mockResolvedValue(fail('The Lane is not paused'));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Supersede recovery decision' }));
    fireEvent.change(screen.getByLabelText('Range Incident Report reference'), { target: { value: 'RIR-25M-002' } });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Jury Member C' } });
    fireEvent.change(screen.getByLabelText('Decision statement'), { target: { value: 'The Jury revises it.' } });
    fireEvent.click(screen.getByLabelText(/I confirm this is an official recovery decision/i));
    fireEvent.click(screen.getByRole('button', { name: 'Supersede decision' }));
    expect(await screen.findByText('The decision was superseded')).toBeInTheDocument();
    expect(screen.getByLabelText('Decision statement')).toHaveValue('The Jury revises it.');

    fireEvent.click(screen.getByRole('button', { name: 'Start series recovery' }));
    fireEvent.click(screen.getByLabelText(/I confirm the Lane is paused, clear and ready/i));
    fireEvent.click(screen.getByRole('button', { name: 'Start competition series recovery' }));
    expect(await screen.findByText('The Lane is not paused')).toBeInTheDocument();
  });

  it('shows a failed recovery cancellation as the response message', async () => {
    listByScope.mockResolvedValue(ok([qualificationFixture('RUNNING')]));
    cancelQualificationRecoveryExecution.mockResolvedValue(fail('The run already completed'));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel run' }));
    fireEvent.change(screen.getByLabelText('Cancellation reason'), { target: { value: 'Withdrawn.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recovery run' }));
    expect(await screen.findByText('The run already completed')).toBeInTheDocument();
  });

  it('shows a failed recovery score application as the response message', async () => {
    listByScope.mockResolvedValue(ok([qualificationFixture('COMPLETED')]));
    adjudicateQualificationRecoveryExecution.mockResolvedValue(fail('The Lane evidence changed'));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Review and apply score' }));
    fireEvent.change(screen.getByLabelText('Adjudicating official'), { target: { value: 'Jury Member B' } });
    fireEvent.change(screen.getByLabelText('Adjudication statement'), { target: { value: 'Checked.' } });
    fireEvent.click(screen.getByLabelText(/authorize this MATCH score change/i));
    fireEvent.click(screen.getByRole('button', { name: 'Apply recovery score' }));
    expect(await screen.findByText('The Lane evidence changed')).toBeInTheDocument();
  });

  it('shows a failed retain-series settlement as the response message', async () => {
    listByScope.mockResolvedValue(ok([retainSeriesFixture()]));
    applyQualificationRecoverySettlement.mockResolvedValue(fail('The series is incomplete'));
    render(
      <RangeInterruptionsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        competitionId={COMPETITION_ID}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Review and retain recorded series' }));
    fireEvent.change(screen.getByLabelText('Applying official'), { target: { value: 'Jury Member B' } });
    fireEvent.change(screen.getByLabelText('Settlement statement'), { target: { value: 'Checked.' } });
    fireEvent.click(screen.getByLabelText(/confirm the full recorded series/i));
    fireEvent.click(screen.getByRole('button', { name: 'Retain recorded series' }));
    expect(await screen.findByText('The series is incomplete')).toBeInTheDocument();
  });
});

import { fixture } from './fixtures';

it('offers a Qualification snapshot only for the three safety and technical MATCH causes', async () => {
  listByScope.mockResolvedValue(ok([]));
  render(
    <RangeInterruptionsPanel
      primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
      competitionId={COMPETITION_ID}
      qualificationTimedTargetCompetitionTypeId="P25"
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Open record' }));
  const cause = screen.getByLabelText('Cause');
  const phase = screen.getByLabelText('Firing phase');
  const hint = /Select a Lane with a live series snapshot/;
  for (const value of ['ATHLETE_NON_FAULT', 'SINGLE_TARGET_FAILURE', 'ALL_TARGET_FAILURE']) {
    fireEvent.change(cause, { target: { value } });
    expect(screen.getByText(hint)).toBeInTheDocument();
  }
  fireEvent.change(phase, { target: { value: 'SIGHTING' } });
  expect(screen.queryByText(hint)).toBeNull();
  fireEvent.change(phase, { target: { value: 'MATCH' } });
  for (const value of ['OTHER', 'FIRING_POINT_MOVE']) {
    fireEvent.change(cause, { target: { value } });
    expect(screen.queryByText(hint)).toBeNull();
  }
});

it('retries with the original official and statement and shows the most recent failure', async () => {
  const record = qualificationFixture('ADJUDICATION_FAILED');
  const execution = record.qualificationRecoveryExecutions[0]!;
  execution.priorRequest = { appliedBy: 'Original official', statement: 'Original statement' };
  execution.latestError = 'Score failure';
  listByScope.mockResolvedValue(ok([record]));
  render(
    <RangeInterruptionsPanel
      primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
      competitionId={COMPETITION_ID}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Retry score application' }));
  expect(screen.queryByText('Start failure')).toBeNull();
  expect(screen.getAllByText('Score failure').length).toBeGreaterThan(0);
  expect(screen.getByLabelText('Adjudicating official')).toHaveValue('Original official');
  expect(screen.getByLabelText('Adjudication statement')).toHaveValue('Original statement');
  expect(screen.getByLabelText('Adjudicating official')).toHaveAttribute('readonly');
  expect(screen.getByLabelText('Adjudication statement')).toHaveAttribute('readonly');
});

it('requires a new firing confirmation after switching recovery phase', async () => {
  listByScope.mockResolvedValue(ok([qualificationFixture()]));
  render(
    <RangeInterruptionsPanel
      primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
      competitionId={COMPETITION_ID}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Start extra sighting' }));
  const confirmation = /I confirm the Lane is paused, clear and ready/i;
  fireEvent.click(screen.getByLabelText(confirmation));
  expect(screen.getByLabelText(confirmation)).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Start series recovery' }));
  expect(screen.getByLabelText(confirmation)).not.toBeChecked();
  expect(screen.getByRole('button', { name: 'Start competition series recovery' })).toBeDisabled();
});

it('discards a pending recovery form on switching records', async () => {
  const next = qualificationFixture();
  next.id = '77777777-7777-4777-8777-777777777777';
  next.summary = 'Second interruption';
  next.qualificationTimedTargetRecoveryDecisions[0]!.id = '88888888-8888-4888-8888-888888888888';
  next.qualificationTimedTargetRecoveryDecisions[0]!.caseId = next.id;
  listByScope.mockResolvedValue(ok([next, qualificationFixture()]));
  render(
    <RangeInterruptionsPanel
      primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
      competitionId={COMPETITION_ID}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Start series recovery' }));
  fireEvent.click(screen.getByLabelText(/I confirm the Lane is paused, clear and ready/i));
  fireEvent.click(screen.getByRole('button', { name: /Second interruption/ }));
  expect(screen.getByRole('heading', { name: 'Second interruption' })).toBeInTheDocument();
  expect(screen.queryByLabelText(/I confirm the Lane is paused, clear and ready/i)).toBeNull();
});

const entry = (type: RangeInterruptionCaseDto['entries'][number]['type'], index: number) => ({
  id: `7777777${index}-7777-4777-8777-777777777777`,
  caseId: INTERRUPTION_ID,
  type,
  occurredAt: '2026-08-31T01:06:00.000Z',
  statement: `${type} statement`,
  officialName: 'Officer A',
  ruleReference: null,
  lostTimeSeconds: type === 'ENDED' ? 360 : null,
  extensionSeconds: type === 'TIME_GRANTED' ? 60 : null,
  authorizedRemainingSeconds: type === 'TIME_GRANTED' ? 300 : null,
  unlimitedSightingShots: type === 'TIME_GRANTED' ? true : null,
  incidentReportReference: null,
  commandId: null,
  recordedAt: '2026-08-31T01:06:00.000Z',
});
