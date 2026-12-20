import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ResultsWorkspace as ResultsView } from '@/renderer/presentation/features/results/ResultsWorkspace';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import type { MixedTeamFinalResultDto } from '@/shared/ipc/contracts';
import type { FinalRankedResultDto, RankedResultDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

import {
  resultsService,
  teamResultsService,
  boardService,
  estBackupVerificationService,
  scoringDecisionsService,
  resultVerificationService,
  resultPublicationService,
  finalPlacementReviewService,
} from '@/renderer/services';
vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { getByEvent, getByRelay, getFinalByEvent, confirm } = vi.mocked(resultsService);
const { getMixedFinal } = vi.mocked(teamResultsService);
const { openResultsListPrint, openEstBackupSourcePrint } = vi.mocked(boardService);
const { list: listBackupRuns, listSources: listBackupSources } = vi.mocked(estBackupVerificationService);
const { listByResult, add } = vi.mocked(scoringDecisionsService);
const { getStatus: getVerificationStatus } = vi.mocked(resultVerificationService);
const { getStatus: getPublicationStatus } = vi.mocked(resultPublicationService);
const { getStatus: getPlacementReviewStatus, record: recordPlacementReview } = vi.mocked(finalPlacementReviewService);
function selectRelay(value: string) {
  fireEvent.change(screen.getByLabelText('Relay:'), { target: { value } });
}

function createResult(id: string, relayNumber: number, playerName: string): RankedResultDto {
  return {
    id,
    participantId: `participant-${id}`,
    rank: relayNumber,
    playerName,
    familyName: playerName,
    affiliation: 'Test Team',
    relayNumber,
    seriesScores: [100],
    baseTotalScore: 100,
    totalScore: 100,
    scoreAdjustment: 0,
    deductionTotal: 0,
    remarks: [],
    entryStatus: 'COMPETING',
    classificationCode: null,
    decisionCount: 0,
    projectionIssues: [],
    evidenceSummary: {
      expectedShots: 10,
      linkedShots: 10,
      independentDecimalShots: 10,
      innerTenClassifiedShots: 10,
      scoreConflicts: 0,
    },
    revision: 'a'.repeat(64),
    confirmedAt: '2026-01-01T00:00:00.000Z',
    status: 'published',
  };
}

const eventOneResults = [
  createResult('result-1', 1, 'Relay One Athlete'),
  createResult('result-2', 2, 'Relay Two Athlete'),
];

const finalResult: FinalRankedResultDto = {
  id: 'final-result-1',
  participantId: 'final-participant-1',
  sourceRank: 1,
  rank: 1,
  playerName: 'Final Athlete',
  affiliation: 'Final Team',
  firingPointNumber: 1,
  stage1Shots: Array.from({ length: 10 }, () => 10),
  stage1Total: 100,
  stage2Shots: [10, 10],
  stage2Total: 20,
  seriesScores: [50, 50, 10, 10],
  seriesShotCounts: [5, 5, 1, 1],
  baseTotalScore: 120,
  totalScore: 119,
  scoreAdjustment: 1,
  deductionTotal: 1,
  classificationCode: null,
  decisionCount: 1,
  projectionIssues: ['Final placement must be reviewed after a score or classification intervention'],
  scoringRevision: 'c'.repeat(64),
  placementReviewId: null,
  placementReviewRequired: true,
  remarks: 'One-point deduction',
  status: 'in_progress',
};

describe('ResultsView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listBackupRuns.mockResolvedValue(ok([]));
    listBackupSources.mockResolvedValue(
      ok([
        {
          id: 'source-1',
          eventId: 'event-1',
          fileName: 'backup.csv',
          sourceName: 'EST',
          sourceReference: 'Backup',
          sizeBytes: 50,
          sha256: 'a'.repeat(64),
          recordsSha256: 'b'.repeat(64),
          format: 'CSV',
          recordCount: 2,
          importedAt: '2026-09-09T00:00:00.000Z',
        },
      ]),
    );
    openEstBackupSourcePrint.mockResolvedValue(ok('source-window'));
    listByResult.mockResolvedValue(ok({ decisions: [] }));
    add.mockImplementation(async (input) =>
      ok({
        ...input,
        id: 'decision',
        eventId: input.resultScope === 'FINAL' ? 'event-final' : 'event-1',
        participantId: input.resultScope === 'FINAL' ? finalResult.participantId : eventOneResults[0]!.participantId,
        relayNumber: 1,
        resultIdAtDecision: input.resultId,
        sourceCompetitionId: null,
        pointsX10: input.pointsX10 ?? null,
        seriesIndex: input.seriesIndex ?? null,
        shotIndex: input.shotIndex ?? null,
        classificationCode: input.classificationCode ?? null,
        incidentReportNumber: input.incidentReportNumber ?? null,
        internalNote: input.internalNote ?? null,
        decidedAt: '2026-09-09T00:00:00.000Z',
        reversesDecisionId: null,
        active: true,
      }),
    );
    getVerificationStatus.mockResolvedValue(
      ok({
        eventId: 'event-1',
        resultScope: 'QUALIFICATION' as const,
        snapshotRevision: 'b'.repeat(64),
        configuredIndividualChecks: 10,
        configuredTeamChecks: 0,
        requiredIndividualChecks: 2,
        requiredTeamChecks: 0,
        teamVerificationSupported: true,
        checkedIndividualResults: 0,
        checkedTeamResults: 0,
        teamVerificationRunId: null,
        allResultsConfirmed: false,
        readyForApproval: false,
        issues: ['All qualification results must be confirmed'],
        results: eventOneResults.map((result) => ({
          entryStatus: result.entryStatus,
          subjectKind: 'INDIVIDUAL' as const,
          subjectId: result.participantId,
          resultId: result.id,
          participantId: result.participantId,
          revision: result.revision,
          rank: result.rank,
          playerName: result.playerName,
          affiliation: result.affiliation,
          relayNumber: result.relayNumber,
          totalScore: result.totalScore,
          classificationCode: result.classificationCode,
          decisionCount: result.decisionCount,
          projectionIssues: result.projectionIssues,
          status: result.status,
          evidenceSummary: result.evidenceSummary,
          required: true,
          latestCheck: null,
          currentCheck: null,
        })),
        currentApproval: null,
        approvalHistory: [],
      }),
    );
    getByEvent.mockImplementation(({ eventId }: { eventId: string }) =>
      Promise.resolve(
        ok({
          eventId,
          results: eventId === 'event-1' ? eventOneResults : [createResult('result-3', 1, 'New Event Athlete')],
        }),
      ),
    );
    getByRelay.mockImplementation(({ eventId, relayNumber }: { eventId: string; relayNumber: number }) =>
      Promise.resolve(
        ok({
          eventId,
          relayNumber,
          results: eventId === 'event-1' ? eventOneResults.filter((result) => result.relayNumber === relayNumber) : [],
        }),
      ),
    );
    getFinalByEvent.mockImplementation(({ eventId }: { eventId: string }) =>
      Promise.resolve(ok({ eventId, results: [finalResult] })),
    );
    getMixedFinal.mockResolvedValue(ok([]));
    getPlacementReviewStatus.mockResolvedValue(
      ok({
        eventId: 'event-final',
        scoringRevision: 'e'.repeat(64),
        reviewRequired: true,
        issues: ['Final placements require review after a score or classification intervention'],
        results: [finalResult],
        currentReview: null,
        reviewHistory: [],
      }),
    );
    recordPlacementReview.mockImplementation(async (input) =>
      ok({
        ...input,
        id: 'review',
        type: 'REVIEW' as const,
        recordedAt: '2026-09-09T00:00:00.000Z',
        reversesReviewId: null,
        active: true,
        current: true,
      }),
    );
    getPublicationStatus.mockResolvedValue(
      ok({
        eventId: 'event-1',
        resultScope: 'QUALIFICATION' as const,
        status: 'DRAFT' as const,
        publicationRevision: '0',
        currentRows: [],
        publishedRows: null,
        preliminaryId: null,
        publicationSnapshotRevision: null,
        currentSnapshotRevision: 'b'.repeat(64),
        publicationCurrent: false,
        postedAt: null,
        protestEndsAt: null,
        openProtestReferences: [],
        officialPublishedAt: null,
        approvalId: null,
        canRegisterProtest: false,
        canPublishOfficial: false,
        issues: ['Preliminary results have not been published'],
        history: [],
      }),
    );
  });

  it.each(['empty', 'failed'] as const)('prints retained sources when result loading is %s', async (state) => {
    getByEvent.mockResolvedValueOnce(
      state === 'empty' ? ok({ eventId: 'event-1', results: [] }) : fail('Results unavailable'),
    );
    const { rerender } = render(<ResultsView eventId="event-1" />);
    await screen.findByText(state === 'empty' ? 'No results' : 'Results unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'EST backup verification' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Print source' }));
    expect(openEstBackupSourcePrint).toHaveBeenCalledWith({ sourceId: 'source-1' });
    expect(listBackupSources).toHaveBeenCalledWith({ eventId: 'event-1' });
    await act(async () => rerender(<ResultsView eventId="event-2" />));
    expect(screen.queryByRole('button', { name: 'Print source' })).not.toBeInTheDocument();
    await act(async () => rerender(<ResultsView eventId="event-2" readOnly />));
    expect(screen.queryByRole('button', { name: 'EST backup verification' })).not.toBeInTheDocument();
  });

  it.each(['RPO', 'MQS', 'OOC'] as const)(
    'shows %s and its score in the saved qualification result table',
    async (entryStatus) => {
      getByEvent.mockResolvedValue(
        ok({ eventId: 'event-1', results: [{ ...eventOneResults[0]!, rank: 0, entryStatus }] }),
      );
      render(<ResultsView eventId="event-1" />);
      expect(await screen.findByText(entryStatus)).toBeInTheDocument();
      expect(screen.getAllByText('100.0').length).toBeGreaterThan(0);
    },
  );

  it('opens the independent RTS result-verification workflow', async () => {
    render(<ResultsView eventId="event-1" eventName="Qualification" />);

    fireEvent.click(await screen.findByRole('button', { name: 'RTS verification' }));

    await waitFor(() =>
      expect(getVerificationStatus).toHaveBeenCalledWith({ eventId: 'event-1', resultScope: 'QUALIFICATION' }),
    );
    expect(screen.getByRole('dialog', { name: 'RTS result verification — Qualification' })).toBeInTheDocument();
    expect(screen.getByText('0 / 2')).toBeInTheDocument();
  });

  it('opens the result publication workflow independently from score confirmation', async () => {
    render(<ResultsView eventId="event-1" eventName="Qualification" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Publication' }));

    await waitFor(() =>
      expect(getPublicationStatus).toHaveBeenCalledWith({ eventId: 'event-1', resultScope: 'QUALIFICATION' }),
    );
    expect(screen.getByRole('dialog', { name: 'Result publication — Qualification' })).toBeInTheDocument();
    expect(screen.getByText('Preliminary results have not been published')).toBeInTheDocument();
  });

  it('keeps every relay available after filtering to one relay', async () => {
    render(<ResultsView eventId="event-1" />);

    await screen.findByText('Relay Two Athlete');
    fireEvent.change(screen.getByLabelText('Relay:'), { target: { value: '1' } });

    await waitFor(() => expect(getByRelay).toHaveBeenCalledWith({ eventId: 'event-1', relayNumber: 1 }));
    expect(await screen.findByRole('option', { name: 'Relay 2' })).toBeInTheDocument();
  });

  it.each([
    ['a failed response', () => fail('Results unavailable'), 'Results unavailable', 'Results unavailable'],
    [
      'a failed response without an error',
      () => ({ success: false as const }),
      'Failed to load results',
      'Failed to load relay results',
    ],
  ])(
    'shows %s of the event or a relay as its message or fallback text',
    async (_case, response, eventText, relayText) => {
      vi.mocked(resultsService.getByEvent, { partial: true }).mockResolvedValueOnce(response());
      const { unmount } = render(<ResultsView eventId="event-1" />);
      expect(await screen.findByText(eventText)).toBeInTheDocument();
      unmount();

      vi.mocked(resultsService.getByRelay, { partial: true }).mockResolvedValueOnce(response());
      render(<ResultsView eventId="event-1" />);
      await screen.findByText('Relay Two Athlete');
      selectRelay('2');
      expect(await screen.findByText(relayText)).toBeInTheDocument();
      expect(screen.queryByText('Relay Two Athlete')).not.toBeInTheDocument();
    },
  );

  it('shows a rejected read of the event or a relay without a message as its fallback text', async () => {
    getByEvent.mockRejectedValueOnce('offline');
    const { unmount } = render(<ResultsView eventId="event-1" />);
    expect(await screen.findByText('Failed to load results')).toBeInTheDocument();
    unmount();

    getByRelay.mockRejectedValueOnce('offline');
    render(<ResultsView eventId="event-1" />);
    await screen.findByText('Relay Two Athlete');
    selectRelay('2');
    expect(await screen.findByText('Failed to load relay results')).toBeInTheDocument();
  });

  it('resets the relay filter when switching events', async () => {
    const { rerender } = render(<ResultsView eventId="event-1" />);

    await screen.findByText('Relay Two Athlete');
    fireEvent.change(screen.getByLabelText('Relay:'), { target: { value: '2' } });
    await waitFor(() => expect(getByRelay).toHaveBeenCalledWith({ eventId: 'event-1', relayNumber: 2 }));

    rerender(<ResultsView eventId="event-2" />);

    expect(await screen.findByText('New Event Athlete')).toBeInTheDocument();
    expect(screen.getByLabelText('Relay:')).toHaveValue('all');
    expect(getByEvent).toHaveBeenCalledWith({ eventId: 'event-2' });
  });

  it('appends a non-destructive deduction from the result decision panel', async () => {
    render(<ResultsView eventId="event-1" />);

    await screen.findByText('Relay One Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'Scoring decisions for Relay One Athlete' }));
    await screen.findByRole('dialog', { name: 'Scoring decisions — Relay One Athlete' });
    getByEvent.mockResolvedValueOnce(
      ok({
        eventId: 'event-1',
        results: [
          { ...createResult('result-1', 1, 'Relay One Athlete'), totalScore: 98, deductionTotal: 2, decisionCount: 1 },
        ],
      }),
    );

    fireEvent.change(screen.getByLabelText('Public result-list remark'), {
      target: { value: 'Two-point deduction' },
    });
    fireEvent.change(screen.getByLabelText('Official / jury member'), { target: { value: 'Jury A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append decision' }));

    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({
          resultId: 'result-1',
          resultScope: 'QUALIFICATION',
          type: 'DEDUCTION',
          applicationPolicy: 'LOWEST_SHOT_IN_SERIES',
          pointsX10: 20,
          seriesIndex: 0,
          publicRemark: 'Two-point deduction',
          officialName: 'Jury A',
        }),
      ),
    );
    await screen.findByRole('cell', { name: '98.0' });
    expect(
      within(screen.getByRole('dialog', { name: 'Scoring decisions — Relay One Athlete' })).getByText('98.0'),
    ).toBeVisible();
  });

  it('opens the same append-only decision workflow for a Final result and reloads its projection', async () => {
    render(<ResultsView eventId="event-final" eventName="Final" round="Final" />);

    expect(await screen.findByText('Final Athlete')).toBeInTheDocument();
    expect(screen.getAllByText('Placement review required').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Scoring decisions for Final Athlete' }));

    await waitFor(() =>
      expect(listByResult).toHaveBeenCalledWith({ resultId: 'final-result-1', resultScope: 'FINAL' }),
    );
    getFinalByEvent.mockResolvedValueOnce(
      ok({
        eventId: 'event-final',
        results: [
          { ...finalResult, totalScore: 117, deductionTotal: 3, decisionCount: 2, placementReviewRequired: false },
        ],
      }),
    );
    expect(screen.getByText('Available series: S1 (5), S2 (5), S3 (1), S4 (1)')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Public result-list remark'), {
      target: { value: 'Final deduction confirmed' },
    });
    fireEvent.change(screen.getByLabelText('Official / jury member'), { target: { value: 'Final Jury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append decision' }));

    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({
          resultId: 'final-result-1',
          resultScope: 'FINAL',
          type: 'DEDUCTION',
          publicRemark: 'Final deduction confirmed',
          officialName: 'Final Jury',
        }),
      ),
    );
    await waitFor(() => expect(getFinalByEvent).toHaveBeenCalledTimes(2));
    await screen.findByRole('cell', { name: '117.0' });
    const panel = within(screen.getByRole('dialog', { name: 'Scoring decisions — Final Athlete' }));
    expect(panel.getByText('117.0')).toBeVisible();
    expect(panel.queryByText(/Final placement requires/)).toBeNull();
  });

  it('records an explicit Final placement review against its scoring snapshot', async () => {
    render(<ResultsView eventId="event-final" eventName="Final" round="Final" />);

    await screen.findByText('Final Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'Review placements' }));
    expect(await screen.findByRole('dialog', { name: 'Final placement review — Final' })).toBeInTheDocument();
    expect(getPlacementReviewStatus).toHaveBeenCalledWith({ eventId: 'event-final' });

    fireEvent.change(screen.getByLabelText('Reviewed rank for Final Athlete'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Official / Jury member'), { target: { value: 'Final Jury Chair' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record placement review' }));

    await waitFor(() =>
      expect(recordPlacementReview).toHaveBeenCalledWith({
        eventId: 'event-final',
        scoringRevision: 'e'.repeat(64),
        placements: [
          {
            resultId: 'final-result-1',
            participantId: 'final-participant-1',
            rank: 2,
          },
        ],
        ruleReference: '6.17',
        statement: 'Final placements reviewed against elimination and shoot-off history',
        officialName: 'Final Jury Chair',
      }),
    );
    await waitFor(() => expect(getFinalByEvent).toHaveBeenCalledTimes(2));
  });

  it('does not reload an old event when its confirmation finishes after switching events', async () => {
    let resolveConfirm!: (value: Awaited<ReturnType<typeof confirm>>) => void;
    const confirmation = new Promise<Awaited<ReturnType<typeof confirm>>>((resolve) => {
      resolveConfirm = resolve;
    });
    confirm.mockReturnValue(confirmation);
    const { rerender } = render(<ResultsView eventId="event-1" />);

    await screen.findByText('Relay Two Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm (2)' }));
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith({ eventId: 'event-1', resultIds: ['result-1', 'result-2'] }),
    );

    rerender(<ResultsView eventId="event-2" />);
    expect(await screen.findByText('New Event Athlete')).toBeInTheDocument();

    await act(async () => {
      resolveConfirm(ok({ confirmedCount: 2 }));
      await confirmation;
    });

    expect(screen.getByText('New Event Athlete')).toBeInTheDocument();
    expect(screen.queryByText('Relay One Athlete')).not.toBeInTheDocument();
    expect(getByEvent.mock.calls.map(([input]) => input)).toEqual([{ eventId: 'event-1' }, { eventId: 'event-2' }]);
  });

  describe('loading, confirming and printing', () => {
    const mixedTeamResult: MixedTeamFinalResultDto = {
      id: '66666666-6666-4666-8666-666666666666',
      eventId: '77777777-7777-4777-8777-777777777777',
      sourceCompetitionId: '88888888-8888-4888-8888-888888888888',
      teamId: 'JPN-1',
      teamName: 'Japan 1',
      nationCode: 'JPN',
      rank: 2,
      stage1Total: 102.3,
      stage2Total: 20.4,
      totalScore: 410.2,
      eliminatedAtShot: 4,
      shootoffId: null,
      remarks: 'Shoot-off won',
      members: [
        {
          participantId: 'member-1',
          playerName: 'Alex Mixed',
          gender: 'M',
          firingPointNumber: 3,
          stage1Shots: [],
          stage2Shots: [],
          totalScore: 205.1,
        },
        {
          participantId: 'member-2',
          playerName: 'Bea Mixed',
          gender: 'F',
          firingPointNumber: 4,
          stage1Shots: [],
          stage2Shots: [],
          totalScore: 204,
        },
      ],
    };
    const errorBannerClass = 'border-l-2 border-vscode-error pl-3 text-[13px] text-vscode-error';

    function notifications() {
      return useNotificationStore.getState().notifications.map(({ type, message }) => ({ type, message }));
    }

    beforeEach(() => {
      useNotificationStore.setState({ notifications: [] });
    });

    it.each([
      [
        'a failed Final response',
        () => getFinalByEvent.mockResolvedValue(fail('Final unavailable')),
        'Final unavailable',
      ],
      [
        'a failed Final response without an error',
        () =>
          vi.mocked(resultsService.getFinalByEvent, { partial: true }).mockResolvedValue({ success: false as const }),
        'Failed to load results',
      ],
      [
        'a failed Mixed Team response',
        () => getMixedFinal.mockResolvedValue(fail('Mixed Team unavailable')),
        'Mixed Team unavailable',
      ],
      [
        'a failed Mixed Team response without an error',
        () =>
          vi.mocked(teamResultsService.getMixedFinal, { partial: true }).mockResolvedValue({ success: false as const }),
        'Failed to load Mixed Team results',
      ],
      [
        'the Final failure when both responses failed',
        () => {
          getFinalByEvent.mockResolvedValue(fail('Final unavailable'));
          getMixedFinal.mockResolvedValue(fail('Mixed Team unavailable'));
        },
        'Final unavailable',
      ],
      ['a rejected error', () => getFinalByEvent.mockRejectedValue(new Error('Final rejected')), 'Final rejected'],
      [
        'a rejected value without a message',
        () => getFinalByEvent.mockRejectedValue('offline'),
        'Failed to load results',
      ],
    ])(
      'shows %s while loading Final results and keeps the EST backup verification',
      async (_case, arrange, message) => {
        arrange();
        render(<ResultsView eventId="event-final" eventName="Final" round="Final" />);

        const banner = await screen.findByText(message);

        expect(banner.outerHTML).toBe(`<p class="${errorBannerClass}">${message}</p>`);
        expect(screen.getByRole('button', { name: 'EST backup verification' })).toBeInTheDocument();
        expect(screen.queryByText('Final Athlete')).not.toBeInTheDocument();
        expect(getFinalByEvent).toHaveBeenCalledWith({ eventId: 'event-final' });
        expect(getMixedFinal).toHaveBeenCalledWith({ eventId: 'event-final' });
      },
    );

    it('shows Final loading and ignores the response of an earlier event', async () => {
      let finishEarlierLoad!: (response: Awaited<ReturnType<typeof getFinalByEvent>>) => void;
      getFinalByEvent.mockImplementationOnce(() => new Promise((resolve) => (finishEarlierLoad = resolve)));
      const { rerender } = render(<ResultsView eventId="event-final" eventName="Final" round="Final" />);

      expect(screen.getByText('Loading results…')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'EST backup verification' })).toBeInTheDocument();
      getFinalByEvent.mockResolvedValueOnce(
        ok({
          eventId: 'event-final-2',
          results: [{ ...finalResult, id: 'final-result-2', playerName: 'Second Final Athlete' }],
        }),
      );
      rerender(<ResultsView eventId="event-final-2" eventName="Final" round="Final" />);
      expect(await screen.findByText('Second Final Athlete')).toBeInTheDocument();

      await act(async () => finishEarlierLoad(ok({ eventId: 'event-final', results: [finalResult] })));

      expect(screen.getByText('Second Final Athlete')).toBeInTheDocument();
      expect(screen.queryByText('Final Athlete')).not.toBeInTheDocument();
      expect(screen.queryByText('Loading results…')).not.toBeInTheDocument();
      expect(getFinalByEvent.mock.calls.map(([input]) => input)).toEqual([
        { eventId: 'event-final' },
        { eventId: 'event-final-2' },
      ]);
    });

    it('shows Mixed Team Final results instead of the individual Final table', async () => {
      getMixedFinal.mockResolvedValue(ok([mixedTeamResult]));
      render(<ResultsView eventId="event-final" eventName="Final" round="Final" />);

      expect(await screen.findByRole('heading', { name: 'Mixed Team Final results' })).toBeInTheDocument();
      expect(
        screen.getByText(
          'Team totals combine the two athletes’ recorded Lane scores. Places follow the recorded Final decisions.',
        ),
      ).toBeInTheDocument();
      expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
        'Rank',
        'Team',
        'NOC',
        'Members',
        'Stage 1',
        'Stage 2',
        'Total',
        'Decision',
      ]);
      expect(
        within(screen.getAllByRole('row')[1]!)
          .getAllByRole('cell')
          .map((cell) => cell.textContent),
      ).toEqual([
        '2',
        'Japan 1JPN-1',
        'JPN',
        'M · FP 3 · Alex Mixed · 205.1F · FP 4 · Bea Mixed · 204.0',
        '102.3',
        '20.4',
        '410.2',
        'Placed after shot 4Shoot-off won',
      ]);
      expect(screen.getByRole('button', { name: 'RTS verification' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Results final' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
      expect(screen.queryByText('Final Athlete')).not.toBeInTheDocument();
    });

    it('names the winning Mixed Team and hides its actions when read-only', async () => {
      getMixedFinal.mockResolvedValue(ok([{ ...mixedTeamResult, rank: 1, eliminatedAtShot: null, remarks: '' }]));
      render(<ResultsView eventId="event-final" eventName="Final" round="Final" readOnly />);

      expect(await screen.findByText('Winner')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'RTS verification' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Results final' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'EST backup verification' })).not.toBeInTheDocument();
    });

    it('closes the open result workflows when the event changes', async () => {
      const { rerender } = render(<ResultsView eventId="event-1" eventName="Qualification" />);

      fireEvent.click(await screen.findByRole('button', { name: 'RTS verification' }));
      fireEvent.click(screen.getByRole('button', { name: 'Publication' }));
      fireEvent.click(screen.getByRole('button', { name: 'Scoring decisions for Relay One Athlete' }));
      await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(3));
      rerender(<ResultsView eventId="event-2" eventName="Qualification" />);

      expect(await screen.findByText('New Event Athlete')).toBeInTheDocument();
      expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    });

    it('shows the loading state while confirming and then reloads the selected relay', async () => {
      let finishConfirm!: (response: Awaited<ReturnType<typeof confirm>>) => void;
      confirm.mockReturnValue(new Promise((resolve) => (finishConfirm = resolve)));
      render(<ResultsView eventId="event-1" />);
      await screen.findByText('Relay Two Athlete');
      fireEvent.change(screen.getByLabelText('Relay:'), { target: { value: '2' } });
      await waitFor(() => expect(getByRelay).toHaveBeenCalledWith({ eventId: 'event-1', relayNumber: 2 }));

      fireEvent.click(await screen.findByRole('button', { name: 'Confirm (1)' }));

      expect(confirm).toHaveBeenCalledWith({ eventId: 'event-1', resultIds: ['result-2'] });
      expect(await screen.findByText('Loading results…')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Confirm/ })).not.toBeInTheDocument();
      await act(async () => finishConfirm(ok({ confirmedCount: 1 })));
      await waitFor(() => expect(getByRelay).toHaveBeenCalledTimes(2));
      expect(getByRelay).toHaveBeenLastCalledWith({ eventId: 'event-1', relayNumber: 2 });
      expect(getByEvent).toHaveBeenCalledTimes(1);
      expect(await screen.findByText('Relay Two Athlete')).toBeInTheDocument();
    });

    it.each([
      ['a failed confirmation', fail('Confirmation refused'), 'Confirmation refused'],
      ['a failed confirmation without an error', { success: false as const }, 'Failed to confirm results'],
    ])('reports %s above the results, which stay with their filter', async (_case, response, message) => {
      vi.mocked(resultsService.confirm, { partial: true }).mockResolvedValue(response);
      render(<ResultsView eventId="event-1" />);

      fireEvent.click(await screen.findByRole('button', { name: 'Confirm (2)' }));

      expect((await screen.findByRole('alert')).outerHTML).toBe(
        `<p role="alert" class="${errorBannerClass}">${message}</p>`,
      );
      expect(screen.getByText('Relay One Athlete')).toBeInTheDocument();
      expect(screen.getByLabelText('Relay:')).toHaveValue('all');
      expect(screen.getByRole('button', { name: 'Confirm (2)' })).toBeEnabled();
      expect(getByEvent).toHaveBeenCalledTimes(1);
    });

    it('clears a failed confirmation when the results are loaded again', async () => {
      confirm.mockResolvedValue(fail('Confirmation refused'));
      render(<ResultsView eventId="event-1" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm (2)' }));
      await screen.findByRole('alert');

      fireEvent.change(screen.getByLabelText('Relay:'), { target: { value: '2' } });

      await waitFor(() => expect(getByRelay).toHaveBeenCalledWith({ eventId: 'event-1', relayNumber: 2 }));
      await screen.findByText('Relay Two Athlete');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('opens the print window for the selected relay and disables printing while it opens', async () => {
      let finishOpening!: (response: Awaited<ReturnType<typeof openResultsListPrint>>) => void;
      openResultsListPrint.mockResolvedValueOnce(ok('window'));
      render(<ResultsView eventId="event-1" eventName="Qualification" />);

      fireEvent.click(await screen.findByRole('button', { name: 'Print' }));
      await waitFor(() =>
        expect(openResultsListPrint).toHaveBeenCalledWith({
          eventId: 'event-1',
          eventName: 'Qualification',
          relayNumber: undefined,
        }),
      );
      fireEvent.change(screen.getByLabelText('Relay:'), { target: { value: '2' } });
      await waitFor(() => expect(getByRelay).toHaveBeenCalledWith({ eventId: 'event-1', relayNumber: 2 }));
      openResultsListPrint.mockReturnValueOnce(new Promise((resolve) => (finishOpening = resolve)));
      fireEvent.click(await screen.findByRole('button', { name: 'Print' }));

      expect(await screen.findByRole('button', { name: 'Opening…' })).toBeDisabled();
      expect(openResultsListPrint).toHaveBeenLastCalledWith({
        eventId: 'event-1',
        eventName: 'Qualification',
        relayNumber: 2,
      });
      await act(async () => finishOpening(ok('window')));
      expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled();
      expect(notifications()).toEqual([]);
    });

    it.each([
      ['a failed response', () => openResultsListPrint.mockResolvedValueOnce(fail('Print refused'))],
      ['a rejected value', () => openResultsListPrint.mockRejectedValueOnce('offline')],
    ])('reports %s while opening the print window', async (_case, arrange) => {
      arrange();
      render(<ResultsView eventId="event-final" eventName="Final" round="Final" />);

      fireEvent.click(await screen.findByRole('button', { name: 'Print' }));

      await waitFor(() =>
        expect(notifications()).toEqual([{ type: 'error', message: 'Failed to open the print window' }]),
      );
      expect(openResultsListPrint).toHaveBeenCalledWith({ eventId: 'event-final', eventName: 'Final' });
      expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled();
    });
  });
});
