import { directorLane } from '../../../../../helpers/renderer/laneSnapshot';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FinalControlPanel } from '@/renderer/presentation/features/final-control/FinalControlPanel';
import { finalControlService } from '@/renderer/services';
import type {
  DirectorLaneSnapshotDto,
  FinalCheckpointAssessmentDto,
  FinalControlDecisionDto,
} from '@/shared/ipc/contracts';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { list, assess, recordDecision, retire, voidDecision } = vi.mocked(finalControlService);

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const LANE_A = '22222222-2222-4222-8222-222222222222';
const LANE_B = '33333333-3333-4333-8333-333333333333';
const DECISION_ID = '44444444-4444-4444-8444-444444444444';

const lanes: DirectorLaneSnapshotDto[] = [
  directorLane({
    laneId: LANE_A,
    assignment: {
      competitionId: COMPETITION_ID,
      laneId: LANE_A,
      athlete: { id: LANE_A, name: 'Athlete A', startNumber: 1 },
      assignedAt: null,
      publishedAt: '2026-11-16T01:00:00.000Z',
    },
  }),
  directorLane({
    laneId: LANE_B,
    assignment: {
      competitionId: COMPETITION_ID,
      laneId: LANE_B,
      athlete: { id: LANE_B, name: 'Athlete B', startNumber: 2 },
      assignedAt: null,
      publishedAt: '2026-11-16T01:00:00.000Z',
    },
  }),
];

const ready: FinalCheckpointAssessmentDto = {
  status: 'READY',
  afterShot: 12,
  expectedRank: 8,
  activeLaneIds: [LANE_A, LANE_B],
  candidateLaneIds: [LANE_B],
  resolutionRequirement: 'CLEAR_LOWEST',
  ruleReference: 'ISSF 6.17.4',
  guidance: 'Retire the lowest-ranked finalist.',
};

const pending: FinalControlDecisionDto = {
  id: DECISION_ID,
  competitionId: COMPETITION_ID,
  eventId: null,
  competitionTypeId: 'AR10_FINAL',
  participantCount: 2,
  afterShot: 12,
  rank: 8,
  selectedLaneId: LANE_B,
  scoreSnapshot: [],
  tiedLaneIds: [],
  resolution: 'CLEAR_LOWEST',
  resolutionStatement: null,
  officialName: 'Jury A',
  ruleReference: 'ISSF 6.17.4',
  recordedAt: '2026-09-07T01:00:00.000Z',
  voided: false,
  commandCompleted: false,
  commandAttempts: [],
};

function renderPanel() {
  render(<FinalControlPanel competitionId={COMPETITION_ID} competitionTypeId="AR10_FINAL" lanes={lanes} />);
}

describe('FinalControlPanel failures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    list.mockResolvedValue(ok([]));
    assess.mockResolvedValue(ok(ready));
  });

  it('shows the decision list failure before the assessment failure', async () => {
    list.mockResolvedValue(fail('Final decisions are unavailable'));
    assess.mockResolvedValue(fail('The assessment is unavailable'));
    renderPanel();
    expect(await screen.findByText('Final decisions are unavailable')).toBeInTheDocument();
    expect(screen.queryByText('The assessment is unavailable')).not.toBeInTheDocument();

    list.mockResolvedValue(ok([]));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('The assessment is unavailable')).toBeInTheDocument();
  });

  it('shows a failed decision record as its message without commanding the Lane', async () => {
    recordDecision.mockResolvedValue(fail('Rank 8 is already decided'));
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Official name'), { target: { value: 'Jury A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record and retire rank 8' }));
    expect(await screen.findByText('Rank 8 is already decided')).toBeInTheDocument();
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
    fireEvent.click(screen.getByRole('button', { name: 'Retry Lane command for rank 8' }));
    expect(await screen.findByText('Retry still pending')).toBeInTheDocument();
    expect(retire).toHaveBeenCalledWith({ decisionId: DECISION_ID, officialName: 'Jury C' });
    expect(recordDecision).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('retries the pending decision through one procedure and shows its failure as text', async () => {
    list.mockResolvedValue(ok([pending]));
    retire.mockResolvedValueOnce(fail('MQTT broker is not connected'));
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Official name'), { target: { value: 'Jury B' } });
    const retry = screen.getByRole('button', { name: 'Retry Lane command for rank 8' });
    fireEvent.click(retry);
    expect(await screen.findByText('MQTT broker is not connected')).toBeInTheDocument();
    expect(retire).toHaveBeenCalledWith({ decisionId: DECISION_ID, officialName: 'Jury B' });

    retire.mockRejectedValueOnce('Lane bridge closed');
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    expect(await screen.findByText('Lane bridge closed')).toBeInTheDocument();
    expect(recordDecision).not.toHaveBeenCalled();
  });

  it('shows a failed void as its message', async () => {
    list.mockResolvedValue(ok([pending]));
    voidDecision.mockResolvedValue(fail('The decision is already complete'));
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Official name'), { target: { value: 'Jury B' } });
    fireEvent.change(screen.getByLabelText('Retry / void note'), { target: { value: 'Wrong finalist' } });
    fireEvent.click(screen.getByRole('button', { name: 'Void pending decision' }));
    expect(await screen.findByText('The decision is already complete')).toBeInTheDocument();
    expect(voidDecision).toHaveBeenCalledWith({
      decisionId: DECISION_ID,
      reason: 'Wrong finalist',
      officialName: 'Jury B',
    });
  });
});
