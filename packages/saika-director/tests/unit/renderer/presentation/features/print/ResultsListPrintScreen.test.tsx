import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ResultsListPrintScreen } from '@/renderer/presentation/features/print/ResultsListPrintScreen';
import { championshipService, resultPublicationService, resultsService } from '@/renderer/services';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);

const EVENT_ID = '11111111-1111-4111-8111-111111111111';

const draft = {
  status: 'DRAFT' as const,
  postedAt: null,
  protestEndsAt: null,
  approvalOfficialName: null,
  publicationCurrent: false,
  protestPending: false,
};

function mockQualificationResponses() {
  vi.mocked(resultPublicationService.getPrintableList).mockResolvedValue(ok({ results: [], certification: draft }));
  vi.mocked(championshipService.getParticipants).mockResolvedValue(ok({ participants: [] }));
  vi.mocked(championshipService.getFiringPointAssignments).mockResolvedValue(ok({ assignments: [] }));
  vi.mocked(championshipService.getCompetitionTypes).mockResolvedValue(ok({ types: [] }));
}

describe('ResultsListPrintScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps the controls hidden during loading and allows only Close on an empty list', async () => {
    mockQualificationResponses();
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    try {
      render(<ResultsListPrintScreen config={{ type: 'results-list-print', eventId: EVENT_ID }} />);
      expect(screen.getByText('Loading...')).toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(await screen.findByText('No result data')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(close).toHaveBeenCalledOnce();
    } finally {
      close.mockRestore();
    }
  });

  it('shows a failed Final results load as its message, and the fallback text when the failure has none', async () => {
    vi.mocked(resultsService.getFinalByEvent).mockResolvedValueOnce(fail('Final results are unavailable'));
    const { unmount } = render(
      <ResultsListPrintScreen config={{ type: 'results-list-print', eventId: EVENT_ID, round: 'Final' }} />,
    );
    expect(await screen.findByText('Final results are unavailable')).toBeInTheDocument();
    unmount();

    vi.mocked(resultsService.getFinalByEvent).mockResolvedValueOnce({ success: false, data: null } as never);
    render(<ResultsListPrintScreen config={{ type: 'results-list-print', eventId: EVENT_ID, round: 'Final' }} />);
    expect(await screen.findByText('Failed to retrieve results')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it.each([
    ['DRAFT', 'REFERENCE RESULTS ONLY'],
    ['OFFICIAL', 'REFERENCE RESULTS ONLY — PUBLICATION UNDER REVIEW'],
  ] as const)('prints the reference restriction for a %s list', async (status, label) => {
    mockQualificationResponses();
    vi.mocked(championshipService.getParticipants).mockResolvedValueOnce(
      ok({
        participants: [
          {
            id: 'participant-1',
            playerName: 'Athlete One',
            familyName: 'One',
            affiliation: 'Club',
            logoPath: null,
            sortOrder: 0,
            startNumber: '101',
            issfId: null,
            nationCode: 'JPN',
            gender: 'F',
            entryStatus: 'DNS',
            teamId: null,
            teamName: null,
          },
        ],
      }),
    );
    vi.mocked(resultPublicationService.getPrintableList).mockResolvedValueOnce(
      ok({ results: [], certification: { ...draft, status, referenceOnly: true } }),
    );
    render(<ResultsListPrintScreen config={{ type: 'results-list-print', eventId: EVENT_ID }} />);
    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it.each([
    ['results', () => vi.mocked(resultPublicationService.getPrintableList)],
    ['participants', () => vi.mocked(championshipService.getParticipants)],
    ['firing-point assignments', () => vi.mocked(championshipService.getFiringPointAssignments)],
    ['competition types', () => vi.mocked(championshipService.getCompetitionTypes)],
  ])('shows a failed qualification %s load as its message', async (name, method) => {
    mockQualificationResponses();
    method().mockResolvedValueOnce(fail(`The ${name} are unavailable`));
    render(<ResultsListPrintScreen config={{ type: 'results-list-print', eventId: EVENT_ID }} />);
    expect(await screen.findByText(`The ${name} are unavailable`)).toBeInTheDocument();
  });

  it('shows the fallback text when a failed qualification results load has no message', async () => {
    mockQualificationResponses();
    vi.mocked(resultPublicationService.getPrintableList).mockResolvedValueOnce({ success: false, data: null } as never);
    render(<ResultsListPrintScreen config={{ type: 'results-list-print', eventId: EVENT_ID, relayNumber: 2 }} />);
    expect(await screen.findByText('Failed to retrieve results')).toBeInTheDocument();
    expect(resultPublicationService.getPrintableList).toHaveBeenCalledWith({ eventId: EVENT_ID, relayNumber: 2 });
  });
});
