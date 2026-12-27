import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ResultsView } from '@/renderer/presentation/features/results/ResultsView';
import { ResultsWorkspace } from '@/renderer/presentation/features/results/ResultsWorkspace';
import type { FinalRankedResultDto, MixedTeamFinalResultDto, RankedResultDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

import { resultsService, teamResultsService } from '@/renderer/services';
vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { getByEvent, getByRelay, getFinalByEvent } = vi.mocked(resultsService);
const { getMixedFinal } = vi.mocked(teamResultsService);
/** Renders a workflow panel as its name and data props, with buttons for its callbacks. */
function panelStub(name: string) {
  return function PanelStub(props: Record<string, unknown>) {
    const data = JSON.stringify(props, (key, value: unknown) =>
      typeof value === 'function' ? undefined : key === 'result' ? (value as { id: string }).id : value,
    );
    return (
      <div data-panel={name}>
        {name} {data}
        <button type="button" onClick={props.onClose as () => void}>
          Close {name}
        </button>
        {typeof props.onChanged === 'function' && (
          <button type="button" onClick={props.onChanged as () => void}>
            Changed {name}
          </button>
        )}
      </div>
    );
  };
}

vi.mock('@/renderer/presentation/features/est-backup-verification/EstBackupVerificationPanel', () => ({
  EstBackupVerificationPanel: panelStub('EstBackupVerificationPanel'),
}));
vi.mock('@/renderer/presentation/features/final-placement-review/FinalPlacementReviewPanel', () => ({
  FinalPlacementReviewPanel: panelStub('FinalPlacementReviewPanel'),
}));
vi.mock('@/renderer/presentation/features/result-publication/FinalResultDeclarationPanel', () => ({
  FinalResultDeclarationPanel: panelStub('FinalResultDeclarationPanel'),
}));
vi.mock('@/renderer/presentation/features/result-publication/ResultPublicationPanel', () => ({
  ResultPublicationPanel: panelStub('ResultPublicationPanel'),
}));
vi.mock('@/renderer/presentation/features/result-verification/ResultVerificationPanel', () => ({
  ResultVerificationPanel: panelStub('ResultVerificationPanel'),
}));
vi.mock('@/renderer/presentation/features/scoring-decisions/ScoringDecisionPanel', () => ({
  ScoringDecisionPanel: panelStub('ScoringDecisionPanel'),
}));
vi.mock('@/renderer/presentation/features/team-results/TeamResultsPanel', () => ({
  TeamResultsPanel: panelStub('TeamResultsPanel'),
}));

function qualificationResult(overrides: Partial<RankedResultDto>): RankedResultDto {
  return {
    id: 'result-1',
    participantId: 'participant-1',
    rank: 1,
    playerName: 'First Athlete',
    familyName: 'First',
    affiliation: 'Team A',
    relayNumber: 1,
    seriesScores: [100, 0],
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
    ...overrides,
  };
}

const qualificationResults = [
  qualificationResult({}),
  qualificationResult({
    id: 'result-2',
    participantId: 'participant-2',
    rank: 2,
    playerName: 'Second Athlete',
    relayNumber: 2,
    seriesScores: [98, 97, 96],
    totalScore: 289.5,
    scoreAdjustment: -2,
    remarks: ['Two-point deduction', 'Warning'],
    projectionIssues: ['Score conflict'],
    decisionCount: 2,
    status: 'confirmed',
  }),
  qualificationResult({
    id: 'result-3',
    participantId: 'participant-3',
    rank: 3,
    playerName: 'Third Athlete',
    relayNumber: 2,
    entryStatus: 'RPO',
    status: 'published',
  }),
  qualificationResult({
    id: 'result-4',
    participantId: 'participant-4',
    rank: 4,
    playerName: 'Fourth Athlete',
    classificationCode: 'DSQ',
  }),
];

function finalResult(overrides: Partial<FinalRankedResultDto>): FinalRankedResultDto {
  return {
    id: 'final-1',
    participantId: 'final-participant-1',
    sourceRank: 1,
    rank: 1,
    playerName: 'Final Winner',
    affiliation: 'Final Team',
    firingPointNumber: 1,
    stage1Shots: [],
    stage1Total: 102.1,
    stage2Shots: [],
    stage2Total: 150.4,
    seriesScores: [],
    seriesShotCounts: [],
    baseTotalScore: 252.5,
    totalScore: 252.5,
    scoreAdjustment: 0,
    deductionTotal: 0,
    classificationCode: null,
    decisionCount: 0,
    projectionIssues: [],
    scoringRevision: 'c'.repeat(64),
    placementReviewId: null,
    placementReviewRequired: false,
    remarks: '',
    status: 'finished',
    ...overrides,
  };
}

const finalResults = [
  finalResult({}),
  finalResult({
    id: 'final-2',
    participantId: 'final-participant-2',
    rank: 2,
    playerName: 'Final Second',
    eliminatedAtShot: 24,
    remarks: 'Shoot-off',
    scoreAdjustment: -1,
    decisionCount: 1,
    projectionIssues: ['Placement must be reviewed', 'Score changed'],
    placementReviewRequired: true,
  }),
  finalResult({ id: 'final-3', participantId: 'final-participant-3', rank: 3, playerName: 'Final Third' }),
  finalResult({
    id: 'final-4',
    participantId: 'final-participant-4',
    rank: 4,
    playerName: 'Final Fourth',
    classificationCode: 'DQB',
  }),
];

const mixedTeamResult: MixedTeamFinalResultDto = {
  id: '66666666-6666-4666-8666-666666666666',
  eventId: '77777777-7777-4777-8777-777777777777',
  sourceCompetitionId: '88888888-8888-4888-8888-888888888888',
  teamId: 'JPN-1',
  teamName: 'Japan 1',
  nationCode: 'JPN',
  rank: 1,
  stage1Total: 102.3,
  stage2Total: 20.4,
  totalScore: 410.2,
  eliminatedAtShot: null,
  shootoffId: null,
  remarks: '',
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
  ],
};

const pending = () => new Promise<never>(() => undefined);

function arrangeQualification(state: 'results' | 'empty' | 'failed' | 'loading') {
  if (state === 'loading') getByEvent.mockImplementation(pending);
  else if (state === 'failed') getByEvent.mockResolvedValue(fail('Results unavailable'));
  else getByEvent.mockResolvedValue(ok({ eventId: 'event-1', results: state === 'empty' ? [] : qualificationResults }));
}

function arrangeFinal(state: 'individual' | 'mixed' | 'empty' | 'failed' | 'loading') {
  if (state === 'loading') getFinalByEvent.mockImplementation(pending);
  else if (state === 'failed') getFinalByEvent.mockResolvedValue(fail('Final unavailable'));
  else
    getFinalByEvent.mockResolvedValue(
      ok({ eventId: 'event-final', results: state === 'individual' ? finalResults : [] }),
    );
  getMixedFinal.mockResolvedValue(ok(state === 'mixed' ? [mixedTeamResult] : []));
}

const settledText = {
  results: 'Fourth Athlete',
  empty: 'No results',
  failed: 'Results unavailable',
  loading: 'Loading results…',
  individual: 'Final Fourth',
  mixed: 'Japan 1',
  finalEmpty: 'No final results',
  finalFailed: 'Final unavailable',
} as const;

function clickAll(names: readonly string[]) {
  for (const name of names) fireEvent.click(screen.getByRole('button', { name }));
}

describe('ResultsView markup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getByRelay.mockResolvedValue(ok({ eventId: 'event-1', relayNumber: 2, results: [] }));
  });

  describe.each([
    ['read-only', ResultsView],
    ['operator', ResultsWorkspace],
  ] as const)('%s', (_mode, View) => {
    it.each(['results', 'empty', 'failed', 'loading'] as const)('renders the %s qualification', async (state) => {
      arrangeQualification(state);
      const { container } = render(<View eventId="event-1" eventName="Qualification" />);
      expect(await screen.findByText(settledText[state])).toBeInTheDocument();
      expect(container.innerHTML).toMatchSnapshot();
    });

    it.each([
      ['individual', 'individual'],
      ['mixed', 'mixed'],
      ['empty', 'finalEmpty'],
      ['failed', 'finalFailed'],
      ['loading', 'loading'],
    ] as const)('renders the %s Final', async (state, text) => {
      arrangeFinal(state);
      const { container } = render(<View eventId="event-final" eventName="Final" round="Final" />);
      expect(await screen.findByText(settledText[text])).toBeInTheDocument();
      expect(container.innerHTML).toMatchSnapshot();
    });
  });

  it.each([
    ['qualification', 'Qualification', 'Fourth Athlete'],
    ['Final', 'Final', 'Final Fourth'],
  ] as const)('renders the read-only %s of the workspace as the results view', async (_round, round, text) => {
    arrangeQualification('results');
    arrangeFinal('individual');
    const { container: board, unmount } = render(<ResultsView eventId="event-1" round={round} readOnly />);
    await screen.findByText(text);
    const boardMarkup = board.innerHTML;
    unmount();

    const { container: workspace } = render(<ResultsWorkspace eventId="event-1" round={round} readOnly />);
    await screen.findByText(text);

    expect(workspace.innerHTML).toBe(boardMarkup);
  });

  describe('operator workflows', () => {
    it('places every qualification workflow after the table and closes each one', async () => {
      arrangeQualification('results');
      const { container } = render(<ResultsWorkspace eventId="event-1" eventName="Qualification" />);
      await screen.findByText('Fourth Athlete');

      clickAll([
        'RTS verification',
        'Publication',
        'Team results',
        'EST backup',
        'Scoring decisions for Second Athlete',
      ]);

      expect(container.innerHTML).toMatchSnapshot();
      for (const name of [
        'ScoringDecisionPanel',
        'ResultVerificationPanel',
        'ResultPublicationPanel',
        'TeamResultsPanel',
        'EstBackupVerificationPanel',
      ]) {
        fireEvent.click(screen.getByRole('button', { name: `Close ${name}` }));
        expect(container.querySelector(`[data-panel="${name}"]`)).toBeNull();
      }
      expect(container.querySelectorAll('[data-panel]')).toHaveLength(0);
    });

    it('reloads the selected relay after a qualification decision changed', async () => {
      arrangeQualification('results');
      getByRelay.mockResolvedValue(
        ok({
          eventId: 'event-1',
          relayNumber: 2,
          results: qualificationResults.filter((result) => result.relayNumber === 2),
        }),
      );
      render(<ResultsWorkspace eventId="event-1" />);
      await screen.findByText('Fourth Athlete');
      fireEvent.change(screen.getByLabelText('Relay:'), { target: { value: '2' } });
      // The previous relay also disappears while the selected results are loading.
      const decisions = await screen.findByRole('button', { name: 'Scoring decisions for Second Athlete' });
      expect(screen.queryByText('Fourth Athlete')).not.toBeInTheDocument();

      fireEvent.click(decisions);
      fireEvent.click(screen.getByRole('button', { name: 'Changed ScoringDecisionPanel' }));

      await waitFor(() => expect(getByRelay).toHaveBeenCalledTimes(2));
      await screen.findByRole('button', { name: 'Changed ScoringDecisionPanel' });
      expect(getByRelay).toHaveBeenLastCalledWith({ eventId: 'event-1', relayNumber: 2 });
      expect(getByEvent).toHaveBeenCalledTimes(1);
    });

    it('places every Final workflow and keeps the placement review apart from the declaration', async () => {
      arrangeFinal('individual');
      const { container } = render(<ResultsWorkspace eventId="event-final" eventName="Final" round="Final" />);
      await screen.findByText('Final Fourth');

      clickAll([
        'Review placements',
        'RTS verification',
        'Results final',
        'EST backup verification',
        'Scoring decisions for Final Second',
      ]);

      expect(container.innerHTML).toMatchSnapshot();
      fireEvent.click(screen.getByRole('button', { name: 'Changed FinalPlacementReviewPanel' }));
      await waitFor(() => expect(getFinalByEvent).toHaveBeenCalledTimes(2));
      fireEvent.click(await screen.findByRole('button', { name: 'Changed ScoringDecisionPanel' }));
      await waitFor(() => expect(getFinalByEvent).toHaveBeenCalledTimes(3));
      await screen.findByRole('button', { name: 'Close ScoringDecisionPanel' });
      for (const name of [
        'ScoringDecisionPanel',
        'FinalPlacementReviewPanel',
        'ResultVerificationPanel',
        'FinalResultDeclarationPanel',
        'EstBackupVerificationPanel',
      ]) {
        fireEvent.click(screen.getByRole('button', { name: `Close ${name}` }));
        expect(container.querySelector(`[data-panel="${name}"]`)).toBeNull();
      }
    });

    it('opens the Mixed Team Final workflows with the Mixed Team backup kind', async () => {
      arrangeFinal('mixed');
      const { container } = render(<ResultsWorkspace eventId="event-final" eventName="Final" round="Final" />);
      await screen.findByText('Japan 1');

      clickAll(['RTS verification', 'Results final', 'EST backup verification']);

      expect(container.innerHTML).toMatchSnapshot();
    });

    it.each(['empty', 'failed', 'loading'] as const)(
      'opens the EST backup verification of a %s qualification below its message',
      async (state) => {
        arrangeQualification(state);
        const { container } = render(<ResultsWorkspace eventId="event-1" />);
        await screen.findByText(settledText[state]);

        fireEvent.click(screen.getByRole('button', { name: 'EST backup verification' }));

        expect(container.innerHTML).toMatchSnapshot();
      },
    );

    it('drops the open Final workflows while the reloaded Final is empty', async () => {
      arrangeFinal('individual');
      const { container } = render(<ResultsWorkspace eventId="event-final" round="Final" />);
      await screen.findByText('Final Fourth');
      clickAll(['Review placements', 'RTS verification']);
      getFinalByEvent.mockResolvedValue(ok({ eventId: 'event-final', results: [] }));

      fireEvent.click(screen.getByRole('button', { name: 'Changed FinalPlacementReviewPanel' }));

      expect(await screen.findByText('No final results')).toBeInTheDocument();
      expect(container.querySelectorAll('[data-panel]')).toHaveLength(0);
    });
  });
});
