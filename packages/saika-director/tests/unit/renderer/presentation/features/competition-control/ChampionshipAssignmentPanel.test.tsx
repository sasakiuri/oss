// SPDX-License-Identifier: Apache-2.0
import { championshipService } from '@/renderer/services';
import { directorLane } from '../../../../../helpers/renderer/laneSnapshot';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChampionshipAssignmentPanel } from '@/renderer/presentation/features/competition-control/components/ChampionshipAssignmentPanel';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const {
  getAll: getChampionships,
  getDetail: getChampionshipDetail,
  getParticipants,
  getFiringPointAssignments,
} = vi.mocked(championshipService, true);

const CHAMPIONSHIP_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const PARTICIPANT_ID = '33333333-3333-4333-8333-333333333333';
const LANE_ID = '44444444-4444-4444-8444-444444444444';

function createLane(): DirectorLaneSnapshotDto {
  return directorLane({
    laneId: LANE_ID,
    laneAlias: 'Lane 1',
    firingPointNumber: 1,
  });
}

async function selectSavedEvent() {
  await screen.findByRole('option', { name: 'Test Championship' });
  fireEvent.change(screen.getByLabelText('Championship'), { target: { value: CHAMPIONSHIP_ID } });
  await screen.findByRole('option', { name: 'Beam Rifle 60 Shots Standing (BR60S)' });
  fireEvent.change(screen.getByLabelText('Event'), { target: { value: EVENT_ID } });
  await waitFor(() => expect(screen.getByLabelText('Relay')).toBeEnabled());
}

describe('ChampionshipAssignmentPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChampionshipStore.getState().reset();
    useNotificationStore.setState({ notifications: [] });
    getChampionships.mockResolvedValue(
      ok({
        championships: [
          {
            id: CHAMPIONSHIP_ID,
            name: 'Test Championship',
            date: '2026-08-26',
            venue: 'Test Range',
            createdAt: '2026-08-01T00:00:00.000Z',
          },
        ],
      }),
    );
    getChampionshipDetail.mockResolvedValue(
      ok({
        id: CHAMPIONSHIP_ID,
        name: 'Test Championship',
        date: '2026-08-26',
        venue: 'Test Range',
        createdAt: '2026-08-01T00:00:00.000Z',
        events: [
          {
            id: EVENT_ID,
            name: 'Beam Rifle 60 Shots Standing',
            eventType: 'BR60S',
            round: 'Qualification',
            sortOrder: 0,
          },
        ],
      }),
    );
    getParticipants.mockResolvedValue(
      ok({
        participants: [
          {
            id: PARTICIPANT_ID,
            playerName: 'Alex Smith',
            affiliation: 'Tokyo',
            logoPath: null,
            sortOrder: 0,
          },
        ],
      }),
    );
    getFiringPointAssignments.mockResolvedValue(
      ok({
        assignments: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            relayNumber: 1,
            firingPointNumber: 1,
            participantId: PARTICIPANT_ID,
          },
        ],
      }),
    );
  });

  it('loads championship assignments and passes a plan for applying them to Lanes', async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    render(
      <ChampionshipAssignmentPanel
        activeCompetitionTypeId="BR60S"
        lanes={[createLane()]}
        disabled={false}
        onCompetitionTypeChange={vi.fn()}
        onApply={onApply}
      />,
    );

    await selectSavedEvent();
    expect(getChampionships).toHaveBeenCalledOnce();
    await screen.findByText('Relay 1: 1/1 assignments can be applied.');
    const applyButton = screen.getByRole('button', { name: 'Apply assignments' });
    expect(applyButton).toBeEnabled();
    fireEvent.click(applyButton);

    await waitFor(() => expect(onApply).toHaveBeenCalledOnce());
    expect(onApply.mock.calls[0]?.[0]).toMatchObject({
      relayNumber: 1,
      assignments: [
        {
          firingPointNumber: 1,
          laneId: LANE_ID,
          athlete: {
            id: PARTICIPANT_ID,
            startNumber: 1,
            name: 'Alex Smith',
          },
        },
      ],
    });
    expect(onApply.mock.calls[0]?.[1]).toEqual({ eventId: EVENT_ID, relayNumber: 1 });
  });

  it('distinguishes missing and duplicate Lanes, duplicate entries and missing participants', async () => {
    const assignments = [3, 1, 5, 2, 3, 4].map((firingPointNumber, index) => ({
      id: String(index),
      relayNumber: 1,
      firingPointNumber,
      participantId: firingPointNumber === 2 ? 'unknown' : PARTICIPANT_ID,
    }));
    getFiringPointAssignments.mockResolvedValue(ok({ assignments }));
    render(
      <ChampionshipAssignmentPanel
        activeCompetitionTypeId="BR60S"
        lanes={[createLane(), directorLane({ laneId: 'second', firingPointNumber: 1 })]}
        disabled={false}
        onCompetitionTypeChange={vi.fn()}
        onApply={vi.fn()}
      />,
    );

    await selectSavedEvent();
    expect(await screen.findByText('Relay 1: 0/6 assignments can be applied.')).toBeVisible();
    expect(screen.getByText('Missing Lanes: firing point 4, firing point 5')).toBeVisible();
    expect(screen.getByText('Duplicate Lanes: firing point 1')).toBeVisible();
    expect(screen.getByText('Duplicate assignments: firing point 3')).toBeVisible();
    expect(screen.getByText('Some assignments reference missing participants.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Apply assignments' })).toBeDisabled();
  });

  it('keeps relay numbers numeric and clears dependent choices when a selection is removed', async () => {
    const assignments = [12, 2].map((relayNumber) => ({
      id: String(relayNumber),
      relayNumber,
      firingPointNumber: 1,
      participantId: PARTICIPANT_ID,
    }));
    getFiringPointAssignments.mockResolvedValue(ok({ assignments }));
    const onApply = vi.fn();
    render(
      <ChampionshipAssignmentPanel
        activeCompetitionTypeId="BR60S"
        lanes={[createLane()]}
        disabled={false}
        onCompetitionTypeChange={vi.fn()}
        onApply={onApply}
      />,
    );

    const relay = screen.getByLabelText('Relay');
    const event = screen.getByLabelText('Event');
    const apply = screen.getByRole('button', { name: 'Apply assignments' });
    expect(event).toBeDisabled();
    expect(relay).toBeDisabled();
    await selectSavedEvent();
    await screen.findByText('Relay 2: 1/1 assignments can be applied.');
    expect(relay).toHaveValue('2');
    fireEvent.change(relay, { target: { value: '12' } });
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ relayNumber: 12 }), {
      eventId: EVENT_ID,
      relayNumber: 12,
    });

    fireEvent.change(relay, { target: { value: '' } });
    expect(apply).toBeDisabled();
    expect(screen.queryByText(/assignments can be applied/)).not.toBeInTheDocument();
    fireEvent.change(event, { target: { value: '' } });
    expect(relay).toBeDisabled();
    expect(getFiringPointAssignments).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText('Championship'), { target: { value: '' } });
    expect(event).toBeDisabled();
    expect(getChampionshipDetail).toHaveBeenCalledOnce();
  });

  it('suggests an initial competition type and requires an active match before applying a relay', async () => {
    const props = {
      lanes: [createLane()],
      onCompetitionTypeChange: vi.fn(),
      onApply: vi.fn(),
      disabled: false,
    };
    const { rerender } = render(<ChampionshipAssignmentPanel {...props} activeCompetitionTypeId={null} />);
    expect(screen.getByText('Create or select a competition before applying an assignment.')).toBeVisible();
    await selectSavedEvent();
    await screen.findByText('Relay 1: 1/1 assignments can be applied.');
    const apply = screen.getByRole('button', { name: 'Apply assignments' });
    expect(apply).toBeDisabled();

    rerender(<ChampionshipAssignmentPanel {...props} activeCompetitionTypeId="BP60" />);
    expect(screen.getByText('The selected event (BR60S) does not match the active competition (BP60).')).toBeVisible();
    expect(apply).toBeDisabled();
    rerender(<ChampionshipAssignmentPanel {...props} activeCompetitionTypeId="BR60S" disabled />);
    expect(apply).toBeDisabled();
    rerender(<ChampionshipAssignmentPanel {...props} activeCompetitionTypeId="BR60S" />);
    expect(apply).toBeEnabled();
    expect(props.onCompetitionTypeChange).toHaveBeenCalledExactlyOnceWith('BR60S');
    expect(props.onApply).not.toHaveBeenCalled();
  });

  it('reports rejected selection reads and ignores stale selection responses', async () => {
    const secondChampionshipId = '66666666-6666-4666-8666-666666666666';
    getChampionships.mockResolvedValue(
      ok({
        championships: [
          {
            id: CHAMPIONSHIP_ID,
            name: 'First Championship',
            date: '2026-08-26',
            venue: 'Test Range',
            createdAt: '2026-08-01T00:00:00.000Z',
          },
          {
            id: secondChampionshipId,
            name: 'Second Championship',
            date: '2026-08-27',
            venue: 'Test Range',
            createdAt: '2026-08-02T00:00:00.000Z',
          },
        ],
      }),
    );

    let resolveFirst!: (value: ReturnType<typeof fail>) => void;
    let rejectSecond!: (error: Error) => void;
    getChampionshipDetail
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }) as never,
      )
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectSecond = reject;
        }) as never,
      );

    render(
      <ChampionshipAssignmentPanel
        activeCompetitionTypeId="BR60S"
        lanes={[createLane()]}
        disabled={false}
        onCompetitionTypeChange={vi.fn()}
        onApply={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const select = await screen.findByLabelText('Championship');
    await screen.findByRole('option', { name: 'Second Championship' });
    fireEvent.change(select, { target: { value: CHAMPIONSHIP_ID } });
    fireEvent.change(select, { target: { value: secondChampionshipId } });

    await act(async () => {
      resolveFirst(fail('Stale failure'));
    });
    expect(select).toBeDisabled();
    expect(useNotificationStore.getState().notifications).toEqual([]);

    await act(async () => {
      rejectSecond(new Error('IPC bridge closed'));
    });
    await waitFor(() => expect(select).toBeEnabled());
    expect(useNotificationStore.getState().notifications.map((n) => [n.type, n.message])).toEqual([
      ['error', 'IPC bridge closed'],
    ]);
  });
});
