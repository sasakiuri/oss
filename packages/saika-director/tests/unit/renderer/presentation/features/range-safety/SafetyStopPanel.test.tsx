import { mqttService } from '@/renderer/services';
import { directorLane } from '../../../../../helpers/renderer/laneSnapshot';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SafetyStopPanel } from '@/renderer/presentation/features/range-safety/SafetyStopPanel';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { activateSafetyStop, clearSafetyStop, getSafetyStopAudit } = vi.mocked(mqttService, true);

const LANE_ID = '11111111-1111-4111-8111-111111111111';
const SECOND_LANE_ID = '33333333-3333-4333-8333-333333333333';
const STOP_ID = '77777777-7777-4777-8777-777777777777';

function lane(stopped = false, assigned = false, laneId = LANE_ID, firingPointNumber = 1): DirectorLaneSnapshotDto {
  return directorLane({
    laneId,
    laneAlias: `Lane ${firingPointNumber}`,
    firingPointNumber,
    safetyState: stopped
      ? {
          laneId,
          status: 'STOPPED',
          safetyStopId: STOP_ID,
          reason: 'Emergency',
          stoppedBy: 'Director',
          stoppedAt: '2026-09-01T01:00:00.000Z',
          timerSnapshot: null,
          clearedBy: null,
          clearanceReason: null,
          clearedAt: null,
          publishedAt: '2026-09-01T01:00:00.000Z',
        }
      : null,
    assignment: assigned
      ? {
          competitionId: '22222222-2222-4222-8222-222222222222',
          laneId,
          athlete: {
            id: `athlete-${firingPointNumber}`,
            name: `Athlete ${firingPointNumber}`,
            startNumber: 100 + firingPointNumber,
          },
          assignedAt: '2026-09-01T00:30:00.000Z',
          publishedAt: '2026-09-01T00:30:00.000Z',
        }
      : null,
    lastSeenAt: '2026-09-01T01:00:00.000Z',
  });
}

describe('SafetyStopPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSafetyStopAudit.mockResolvedValue(ok([]));
    activateSafetyStop.mockResolvedValue(
      ok({
        success: true,
        commands: [{ commandId: crypto.randomUUID(), success: true, action: 'activate-safety-stop', lanes: [] }],
      }),
    );
    clearSafetyStop.mockResolvedValue(
      ok({
        success: true,
        commands: [{ commandId: crypto.randomUUID(), success: true, action: 'clear-safety-stop', lanes: [] }],
      }),
    );
  });

  it('issues an immediate STOP with a stable operation id and all target Lanes', async () => {
    render(<SafetyStopPanel connected lanes={[lane()]} targetLaneIds={[LANE_ID]} />);
    fireEvent.click(screen.getByRole('button', { name: /EMERGENCY STOP/ }));
    await waitFor(() => expect(activateSafetyStop).toHaveBeenCalledOnce());
    expect(activateSafetyStop).toHaveBeenCalledWith({
      safetyStopId: expect.any(String),
      laneIds: [LANE_ID],
      reason: 'Emergency range safety stop',
      officialName: 'Director',
    });
  });

  it('keeps a single immediate range-wide STOP beside live status while compact details are closed', async () => {
    const props = {
      compact: true,
      lanes: [lane(), lane(false, false, SECOND_LANE_ID, 2)],
      targetLaneIds: [LANE_ID, SECOND_LANE_ID],
    };
    const { rerender } = render(<SafetyStopPanel {...props} connected={false} />);
    const bar = screen.getByRole('region', { name: 'Range safety STOP' });
    expect(bar).toHaveClass('sticky', 'top-0', 'z-20');
    const stop = screen.getByRole('button', { name: /EMERGENCY STOP · 2 LANE/ });
    expect(stop).toBeDisabled();
    rerender(<SafetyStopPanel {...props} connected status={<a href="#alerts">2 requests</a>} />);
    expect(within(bar).getByRole('link', { name: '2 requests' })).toBeVisible();
    expect(bar).toContainElement(stop);
    expect(screen.getByLabelText('Responsible official')).not.toBeVisible();
    expect(screen.getByText('Official and reason set')).toBeVisible();
    fireEvent.click(stop);
    await waitFor(() => expect(activateSafetyStop).toHaveBeenCalledOnce());
    expect(activateSafetyStop).toHaveBeenCalledWith({
      safetyStopId: expect.any(String),
      laneIds: [LANE_ID, SECOND_LANE_ID],
      reason: 'Emergency range safety stop',
      officialName: 'Director',
    });
  });

  it('preserves official and reason edits through disclosure and layout changes and reveals incomplete details', async () => {
    const props = { connected: true, lanes: [lane()], targetLaneIds: [LANE_ID] };
    const { rerender } = render(<SafetyStopPanel {...props} compact />);
    const details = () => screen.getByRole('button', { name: 'Safety details' });
    fireEvent.click(details());
    expect(details()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.change(screen.getByLabelText('Responsible official'), { target: { value: ' A. Official ' } });
    fireEvent.change(screen.getByLabelText('STOP reason'), { target: { value: '  ' } });
    fireEvent.click(details());
    expect(screen.getByRole('alert')).toHaveTextContent('Official and reason required');
    fireEvent.click(screen.getByRole('button', { name: /EMERGENCY STOP/ }));
    expect(activateSafetyStop).not.toHaveBeenCalled();
    expect(screen.getByLabelText('STOP reason')).toBeVisible();
    fireEvent.change(screen.getByLabelText('STOP reason'), { target: { value: ' Inspection ' } });
    fireEvent.click(details());
    expect(details()).toHaveAttribute('aria-expanded', 'false');
    rerender(<SafetyStopPanel {...props} />);
    expect(screen.getByLabelText('Responsible official')).toHaveValue(' A. Official ');
    expect(screen.getByLabelText('STOP reason')).toHaveValue(' Inspection ');
    rerender(<SafetyStopPanel {...props} compact />);
    fireEvent.click(screen.getByRole('button', { name: /EMERGENCY STOP/ }));
    await waitFor(() =>
      expect(activateSafetyStop).toHaveBeenCalledWith(
        expect.objectContaining({ officialName: 'A. Official', reason: 'Inspection' }),
      ),
    );
  });

  it('exposes clearance and audit for a partial STOP and retries only pending Lanes under the same STOP', async () => {
    getSafetyStopAudit.mockResolvedValue(
      ok([
        {
          id: crypto.randomUUID(),
          safetyStopId: STOP_ID,
          operation: 'ACTIVATE',
          targetLaneIds: [LANE_ID, SECOND_LANE_ID],
          reason: 'Emergency range safety stop',
          success: false,
          officialName: 'Director',
          occurredAt: '2026-09-01T01:00:00.000Z',
          recordedAt: '2026-09-01T01:00:00.000Z',
          laneOutcomes: [],
          laneClearances: [],
        },
      ]),
    );
    const props = { compact: true, connected: true, targetLaneIds: [LANE_ID, SECOND_LANE_ID] };
    const { rerender } = render(
      <SafetyStopPanel {...props} lanes={[lane(true), lane(false, false, SECOND_LANE_ID, 2)]} />,
    );
    expect(await screen.findByText('Safety command audit (1)')).toBeVisible();
    expect(screen.getByText('1 of 2 stopped')).toBeVisible();
    expect(screen.getByText('Explicit safety clearance')).toBeVisible();
    expect(screen.getByRole('button', { name: /Clear 0 verified Lane/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /EMERGENCY STOP · 1 LANE/ }));
    await waitFor(() =>
      expect(activateSafetyStop).toHaveBeenCalledWith(
        expect.objectContaining({ safetyStopId: STOP_ID, laneIds: [SECOND_LANE_ID] }),
      ),
    );
    rerender(<SafetyStopPanel {...props} lanes={[lane(true), lane(true, false, SECOND_LANE_ID, 2)]} />);
    expect(screen.getByRole('button', { name: 'SAFETY STOP ACTIVE' })).toBeDisabled();
    expect(screen.getByLabelText('Personnel clear for Firing point 2')).toBeVisible();
  });

  it('requires per-Lane athlete, firearm, and personnel checks and states that clearing does not resume timers', async () => {
    render(
      <SafetyStopPanel
        connected
        lanes={[lane(true, true), lane(true, true, SECOND_LANE_ID, 2)]}
        targetLaneIds={[LANE_ID, SECOND_LANE_ID]}
      />,
    );
    expect(screen.getByText(/does not restart a timer/i)).toBeInTheDocument();
    let clearButton = screen.getByRole('button', { name: /Clear 0 verified Lane/ });
    expect(clearButton).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Select safety clearance for Firing point 1'));
    fireEvent.change(screen.getByLabelText('Athlete confirmation for Firing point 1'), {
      target: { value: 'CONFIRMED' },
    });
    expect(clearButton).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Personnel clear for Firing point 1'));
    clearButton = screen.getByRole('button', { name: /Clear 1 verified Lane/ });
    expect(clearButton).toBeEnabled();
    fireEvent.click(clearButton);
    await waitFor(() =>
      expect(clearSafetyStop).toHaveBeenCalledWith({
        safetyStopId: STOP_ID,
        clearanceReason: 'Range inspected and declared safe',
        officialName: 'Director',
        laneClearances: [
          {
            laneId: LANE_ID,
            participantId: 'athlete-1',
            participantName: 'Athlete 1',
            athleteConfirmation: { status: 'CONFIRMED', confirmedBy: 'Athlete 1' },
            firearmCondition: 'UNLOADED_SAFETY_FLAG_INSERTED',
            personnelClear: true,
            verifiedBy: 'Director',
          },
        ],
      }),
    );
  });

  function verify(point: number) {
    fireEvent.click(screen.getByLabelText('Select safety clearance for Firing point ' + point));
    fireEvent.change(screen.getByLabelText('Athlete confirmation for Firing point ' + point), {
      target: { value: 'CONFIRMED' },
    });
    fireEvent.click(screen.getByLabelText('Personnel clear for Firing point ' + point));
  }

  it('forgets only acknowledged checks when a batch clears one of two Lanes', async () => {
    const lanes = [lane(true, true), lane(true, true, SECOND_LANE_ID, 2)];
    clearSafetyStop.mockResolvedValueOnce(
      ok({
        success: false,
        commands: [
          {
            commandId: crypto.randomUUID(),
            action: 'clear-safety-stop',
            success: true,
            lanes: [{ laneId: LANE_ID, status: 'done' }],
          },
          {
            commandId: crypto.randomUUID(),
            action: 'clear-safety-stop',
            success: false,
            lanes: [{ laneId: SECOND_LANE_ID, status: 'timeout' }],
          },
        ],
      }),
    );
    render(<SafetyStopPanel connected lanes={lanes} targetLaneIds={[LANE_ID, SECOND_LANE_ID]} />);
    verify(1);
    verify(2);
    fireEvent.click(screen.getByRole('button', { name: /Clear 2 verified Lane/ }));
    await waitFor(() => expect(getSafetyStopAudit).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Select safety clearance for Firing point 1')).not.toBeChecked();
    expect(screen.getByLabelText('Select safety clearance for Firing point 2')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /Clear 1 verified Lane/ }));
    expect(clearSafetyStop).toHaveBeenLastCalledWith(
      expect.objectContaining({ laneClearances: [expect.objectContaining({ laneId: SECOND_LANE_ID })] }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: /Clear 0 verified Lane/ })).toBeDisabled());
  });

  it.each(['stop', 'time', 'athlete', 'name', 'cleared'])(
    'discards earlier checks when the Lane changes (%s)',
    async (change) => {
      const panel = (target: DirectorLaneSnapshotDto) => (
        <SafetyStopPanel connected lanes={[target]} targetLaneIds={[LANE_ID]} />
      );
      const { rerender } = render(panel(lane(true, true)));
      await waitFor(() => expect(getSafetyStopAudit).toHaveBeenCalledOnce());
      verify(1);
      const clear = () => screen.getByRole('button', { name: /Clear .* verified Lane/ });
      rerender(panel(lane(true, true)));
      expect(clear()).toBeEnabled();
      const next = lane(true, true);
      if (change === 'stop') next.safetyState!.safetyStopId = crypto.randomUUID();
      if (change === 'time') next.safetyState!.stoppedAt = '2026-09-01T01:01:00.000Z';
      if (change === 'athlete') next.assignment!.athlete!.id = 'athlete-2';
      if (change === 'name') next.assignment!.athlete!.name = 'Athlete 2';
      rerender(panel(change === 'cleared' ? lane(false, true) : next));
      expect(screen.queryByRole('button', { name: /Clear 1 verified Lane/ })).toBeNull();
      rerender(panel(lane(true, true)));
      expect(clear()).toBeDisabled();
      expect(screen.getByLabelText('Athlete confirmation for Firing point 1')).toHaveValue('PENDING');
    },
  );

  it('notifies failed STOP and clearance commands with their messages or the fallback texts', async () => {
    useNotificationStore.setState({ notifications: [] });
    const lastNotification = () => {
      const latest = useNotificationStore.getState().notifications.at(-1);
      return latest && { type: latest.type, message: latest.message };
    };
    activateSafetyStop
      .mockResolvedValueOnce(fail('Broker is not connected'))
      .mockRejectedValueOnce(new Error('Command timed out'))
      .mockRejectedValueOnce('offline');
    const { unmount } = render(<SafetyStopPanel connected lanes={[lane()]} targetLaneIds={[LANE_ID]} />);
    const stop = screen.getByRole('button', { name: /EMERGENCY STOP/ });
    fireEvent.click(stop);
    await waitFor(() => expect(lastNotification()).toEqual({ type: 'error', message: 'Broker is not connected' }));
    await waitFor(() => expect(stop).toBeEnabled());
    fireEvent.click(stop);
    await waitFor(() => expect(lastNotification()).toEqual({ type: 'error', message: 'Command timed out' }));
    await waitFor(() => expect(stop).toBeEnabled());
    fireEvent.click(stop);
    await waitFor(() =>
      expect(lastNotification()).toEqual({ type: 'error', message: 'Failed to issue the safety STOP' }),
    );
    expect(getSafetyStopAudit).toHaveBeenCalledTimes(1);
    unmount();

    clearSafetyStop
      .mockResolvedValueOnce(fail('Safety stop is not active', 'CONFLICT'))
      .mockRejectedValueOnce('offline');
    render(<SafetyStopPanel connected lanes={[lane(true, true)]} targetLaneIds={[LANE_ID]} />);
    fireEvent.click(screen.getByLabelText('Select safety clearance for Firing point 1'));
    fireEvent.change(screen.getByLabelText('Athlete confirmation for Firing point 1'), {
      target: { value: 'CONFIRMED' },
    });
    fireEvent.click(screen.getByLabelText('Personnel clear for Firing point 1'));
    const clear = screen.getByRole('button', { name: /Clear 1 verified Lane/ });
    fireEvent.click(clear);
    await waitFor(() => expect(lastNotification()).toEqual({ type: 'error', message: 'Safety stop is not active' }));
    await waitFor(() => expect(clear).toBeEnabled());
    fireEvent.click(clear);
    await waitFor(() =>
      expect(lastNotification()).toEqual({ type: 'error', message: 'Failed to clear the safety latch' }),
    );
    expect(getSafetyStopAudit).toHaveBeenCalledTimes(2);
  });
});
