import { directorLane } from '../../../../../helpers/renderer/laneSnapshot';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MixedTeamFinalControlPanel } from '@/renderer/presentation/features/mixed-team-final-control/MixedTeamFinalControlPanel';
import { mixedTeamFinalControlService } from '@/renderer/services';
import type {
  DirectorLaneSnapshotDto,
  MixedTeamFinalAssessmentDto,
  MixedTeamFinalDecisionDto,
} from '@/shared/ipc/contracts';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { list, assess, recordDecision, retire } = vi.mocked(mixedTeamFinalControlService);

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const LANE_A = '22222222-2222-4222-8222-222222222222';
const LANE_B = '33333333-3333-4333-8333-333333333333';
const LANE_C = '44444444-4444-4444-8444-444444444444';
const LANE_D = '55555555-5555-4555-8555-555555555555';
const DECISION_ID = '66666666-6666-4666-8666-666666666666';

function lane(laneId: string, startNumber: number, teamId: string, gender: 'F' | 'M') {
  return directorLane({
    laneId,
    assignment: {
      competitionId: COMPETITION_ID,
      laneId,
      assignedAt: null,
      publishedAt: '2026-11-16T01:00:00.000Z',
      athlete: {
        startNumber,
        id: `${teamId}-${gender}`,
        name: `${teamId} ${gender}`,
        gender,
        teamId,
        teamName: teamId,
      },
    },
  });
}
const lanes: DirectorLaneSnapshotDto[] = [
  lane(LANE_A, 1, 'TEAM-1', 'F'),
  lane(LANE_B, 2, 'TEAM-1', 'M'),
  lane(LANE_C, 3, 'TEAM-2', 'F'),
  lane(LANE_D, 4, 'TEAM-2', 'M'),
];

const ready: MixedTeamFinalAssessmentDto = {
  status: 'READY',
  afterShot: 18,
  expectedRank: 4,
  activeTeamIds: ['TEAM-1', 'TEAM-2'],
  candidateTeamIds: ['TEAM-2'],
  guidance: 'Retire the lowest team.',
};

const pending: MixedTeamFinalDecisionDto = {
  id: DECISION_ID,
  competitionId: COMPETITION_ID,
  eventId: null,
  competitionTypeId: 'AR10_MIXED_TEAM_FINAL',
  afterShot: 18,
  rank: 4,
  selectedTeamId: 'TEAM-2',
  memberLaneIds: [LANE_C, LANE_D],
  scoreSnapshot: [],
  tiedTeamIds: [],
  resolution: 'CLEAR_LOWEST',
  resolutionStatement: null,
  officialName: 'Jury A',
  ruleReference: 'ISSF 6.18',
  recordedAt: '2026-09-07T01:00:00.000Z',
  voided: false,
  commandCompleted: false,
  latestLaneStatuses: {},
  commandAttempts: [],
};

function renderPanel() {
  render(
    <MixedTeamFinalControlPanel
      competitionId={COMPETITION_ID}
      competitionTypeId="AR10_MIXED_TEAM_FINAL"
      lanes={lanes}
    />,
  );
}

describe('MixedTeamFinalControlPanel failures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    list.mockResolvedValue(ok([]));
    assess.mockResolvedValue(ok(ready));
  });

  it('shows the decision list failure before the assessment failure', async () => {
    list.mockResolvedValue(fail('Team decisions are unavailable'));
    assess.mockResolvedValue(fail('The team assessment is unavailable'));
    renderPanel();
    expect(await screen.findByText('Team decisions are unavailable')).toBeInTheDocument();
    expect(screen.queryByText('The team assessment is unavailable')).not.toBeInTheDocument();

    list.mockResolvedValue(ok([]));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('The team assessment is unavailable')).toBeInTheDocument();
  });

  it('shows a failed decision record as its message without commanding the Lanes', async () => {
    recordDecision.mockResolvedValue(fail('Rank 4 is already decided'));
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Official name'), { target: { value: 'Jury A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record and retire rank 4' }));
    expect(await screen.findByText('Rank 4 is already decided')).toBeInTheDocument();
    expect(retire).not.toHaveBeenCalled();
  });

  it('retries only the most recent incomplete decision and skips later voids and completions', async () => {
    list.mockResolvedValue(
      ok([
        { ...pending, id: crypto.randomUUID() },
        pending,
        { ...pending, id: crypto.randomUUID(), voided: true },
        { ...pending, id: crypto.randomUUID(), commandCompleted: true },
      ]),
    );
    retire.mockResolvedValueOnce(fail('Retry still pending'));
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Official name'), { target: { value: ' Jury C ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry TEAM-2' }));
    expect(await screen.findByText('Retry still pending')).toBeInTheDocument();
    expect(retire).toHaveBeenCalledWith({ decisionId: DECISION_ID, officialName: 'Jury C' });
    expect(recordDecision).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('retries the pending team decision through one procedure and shows its failure as text', async () => {
    list.mockResolvedValue(ok([pending]));
    retire.mockResolvedValueOnce(
      fail('Mixed Team retirement was only partially completed; retry the pending member Lane(s)'),
    );
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Official name'), { target: { value: 'Jury B' } });
    const retry = screen.getByRole('button', { name: 'Retry TEAM-2' });
    fireEvent.click(retry);
    expect(
      await screen.findByText('Mixed Team retirement was only partially completed; retry the pending member Lane(s)'),
    ).toBeInTheDocument();
    expect(retire).toHaveBeenCalledWith({ decisionId: DECISION_ID, officialName: 'Jury B' });

    retire.mockRejectedValue('Lane bridge closed');
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    expect(await screen.findByText('Lane bridge closed')).toBeInTheDocument();
    expect(recordDecision).not.toHaveBeenCalled();
  });
});
