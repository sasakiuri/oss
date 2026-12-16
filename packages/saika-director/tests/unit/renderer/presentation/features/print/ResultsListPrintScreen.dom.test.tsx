import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ResultsListPrintScreen } from '@/renderer/presentation/features/print/ResultsListPrintScreen';
import {
  championshipService,
  resultPublicationService,
  resultVerificationService,
  resultsService,
} from '@/renderer/services';
import type { ParticipantDto, RankedResultDto } from '@/shared/ipc/contracts';

import { ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);

const EVENT_ID = '11111111-1111-4111-8111-111111111111';

function result(
  id: string,
  rank: number,
  relayNumber: number,
  overrides: Partial<RankedResultDto> = {},
): RankedResultDto {
  return {
    id,
    participantId: `participant-${id}`,
    rank,
    playerName: `Athlete ${id}`,
    familyName: id,
    affiliation: 'Club',
    relayNumber,
    seriesScores: [101.4, 102.3],
    baseTotalScore: 203.7,
    totalScore: 203.7,
    scoreAdjustment: 0,
    deductionTotal: 0,
    remarks: [],
    entryStatus: 'COMPETING',
    classificationCode: null,
    decisionCount: 0,
    projectionIssues: [],
    evidenceSummary: {
      expectedShots: 20,
      linkedShots: 20,
      independentDecimalShots: 0,
      innerTenClassifiedShots: 20,
      scoreConflicts: 0,
    },
    revision: 'a'.repeat(64),
    confirmedAt: '2026-08-01T00:00:00.000Z',
    status: 'confirmed',
    ...overrides,
  };
}

function participant(id: string, entryStatus: ParticipantDto['entryStatus'] = 'COMPETING'): ParticipantDto {
  return {
    id: `participant-${id}`,
    playerName: `Athlete ${id}`,
    familyName: id,
    affiliation: 'Club',
    logoPath: null,
    sortOrder: 0,
    startNumber: `10${id}`,
    issfId: null,
    nationCode: 'JPN',
    gender: 'F',
    entryStatus,
    teamId: null,
    teamName: null,
  };
}

const relayOne = [result('A', 1, 1), result('B', 2, 1, { totalScore: 201.2, classificationCode: null })];
const publication = {
  status: 'PROTEST_PENDING' as const,
  postedAt: '2026-08-01T09:00:00.000Z',
  protestEndsAt: '2026-08-01T09:20:00.000Z',
  publicationCurrent: true,
  openProtestReferences: ['P-1'],
};

/** Answers the reads of the results list with the same results, roster and certification. */
function answerReads() {
  vi.mocked(resultsService.getByRelay).mockResolvedValue(ok({ eventId: EVENT_ID, relayNumber: 1, results: relayOne }));
  vi.mocked(championshipService.getParticipants).mockResolvedValue(
    ok({ participants: [participant('A'), participant('B'), participant('C', 'DNS'), participant('D')] }),
  );
  vi.mocked(championshipService.getFiringPointAssignments).mockResolvedValue(
    ok({
      assignments: [
        { id: 'fp-a', relayNumber: 1, firingPointNumber: 1, participantId: 'participant-A' },
        { id: 'fp-b', relayNumber: 1, firingPointNumber: 2, participantId: 'participant-B' },
        { id: 'fp-c', relayNumber: 1, firingPointNumber: 3, participantId: 'participant-C' },
        { id: 'fp-d', relayNumber: 2, firingPointNumber: 1, participantId: 'participant-D' },
      ],
    }) as never,
  );
  vi.mocked(championshipService.getCompetitionTypes).mockResolvedValue(ok({ types: [] }));
  vi.mocked(resultPublicationService.getStatus).mockResolvedValue(ok(publication) as never);
  vi.mocked(resultVerificationService.getStatus).mockResolvedValue(
    ok({ currentApproval: { officialName: 'Jury Chair' } }) as never,
  );
}

describe('ResultsListPrintScreen markup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    answerReads();
  });

  it('prints a relay with its non-competing entries, the precision of its scores and the certification', async () => {
    const { container } = render(
      <ResultsListPrintScreen
        config={{
          type: 'results-list-print',
          eventId: EVENT_ID,
          eventName: 'Air Rifle',
          relayNumber: 1,
          eventType: 'AR60',
        }}
      />,
    );
    await screen.findByText('Athlete A');
    expect(container.innerHTML).toMatchSnapshot();
  });
});
