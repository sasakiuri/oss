import { relayReadinessService } from '@/renderer/services';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { assess, getStartSettings, setStartSettings, record } = vi.mocked(relayReadinessService, true);

import { RelayReadinessPanel } from '@/renderer/presentation/features/relay-readiness/RelayReadinessPanel';

import type { RelayStartSettingsDto } from '@/shared/ipc/contracts/relayReadiness.contract';
const lanes = [{ laneId: 'lane-a', label: 'Lane A' }];
const item = {
  requirement: 'TARGET_MODE_CONFIRMED' as const,
  laneId: 'lane-a',
  phase: 'SIGHTING' as const,
  label: 'Target mode confirmed',
  ruleReference: 'ISSF 6.11',
  required: true,
  confirmed: false,
  latestEntry: null,
};

describe('RelayReadinessPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the persisted start scope and explicitly binds Required mode to the displayed relay', async () => {
    let settings: RelayStartSettingsDto = { competitionId: 'competition-a', relayNumber: 1, mode: 'ADVISORY' };
    assess.mockImplementation(async () =>
      ok({ mode: settings.mode, ready: false, mayStart: settings.mode !== 'REQUIRED', items: [] }),
    );
    getStartSettings.mockImplementation(async () => ok(settings));
    setStartSettings.mockImplementation(async (input) => {
      settings = input;
      return ok(input);
    });
    render(
      <RelayReadinessPanel
        competitionId="competition-a"
        relayNumber={2}
        phase="SIGHTING"
        lanes={[{ laneId: 'lane-a', label: 'Lane A' }]}
      />,
    );
    expect(await screen.findByText(/START uses relay 1/)).toBeInTheDocument();
    expect(
      within(await screen.findByLabelText('Relay start checks'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Advisory', 'Required', 'Disabled']);
    fireEvent.change(screen.getByLabelText('Relay start checks'), { target: { value: 'REQUIRED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply start checks to relay 2' }));
    await waitFor(() =>
      expect(setStartSettings).toHaveBeenCalledWith({
        competitionId: 'competition-a',
        relayNumber: 2,
        mode: 'REQUIRED',
      }),
    );
    expect(await screen.findByText(/START uses relay 2 in required mode/)).toBeInTheDocument();
  });

  it('shows a failed start-settings load and a failed assessment as their messages', async () => {
    assess.mockResolvedValue(ok({ mode: 'ADVISORY', ready: false, mayStart: true, items: [] }));
    getStartSettings.mockResolvedValue(fail('Start settings are unavailable'));
    const { unmount } = render(
      <RelayReadinessPanel competitionId="competition-a" relayNumber={1} phase="SIGHTING" lanes={lanes} />,
    );
    expect(await screen.findByText('Start settings are unavailable')).toBeInTheDocument();
    expect(screen.getByText(/policy … · checks outstanding/)).toBeInTheDocument();
    unmount();

    getStartSettings.mockResolvedValue(ok({ competitionId: 'competition-a', relayNumber: 1, mode: 'ADVISORY' }));
    assess.mockResolvedValue(fail('Relay assessment failed'));
    render(<RelayReadinessPanel competitionId="competition-a" relayNumber={1} phase="SIGHTING" lanes={lanes} />);
    expect(await screen.findByText('Relay assessment failed')).toBeInTheDocument();
    expect(screen.getByText(/START uses relay 1 in advisory mode/)).toBeInTheDocument();
  });

  it('shows failed start-settings and readiness records as their messages', async () => {
    assess.mockResolvedValue(ok({ mode: 'ADVISORY', ready: false, mayStart: true, items: [item] }));
    getStartSettings.mockResolvedValue(ok({ competitionId: 'competition-a', relayNumber: 1, mode: 'ADVISORY' }));
    setStartSettings.mockResolvedValue(fail('Relay 2 has already started', 'CONFLICT'));
    record.mockResolvedValue(fail('Official name is required', 'VALIDATION_ERROR'));
    render(<RelayReadinessPanel competitionId="competition-a" relayNumber={2} phase="SIGHTING" lanes={lanes} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply start checks to relay 2' }));
    expect(await screen.findByText('Relay 2 has already started')).toBeInTheDocument();
    expect(assess).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Range Officer' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Official name is required')).toBeInTheDocument();
    expect(screen.queryByText('Relay 2 has already started')).not.toBeInTheDocument();
    expect(assess).toHaveBeenCalledTimes(1);
  });

  it('does not allow sighting confirmations after switching to a match that fails to load', async () => {
    assess
      .mockResolvedValueOnce(ok({ mode: 'ADVISORY', ready: false, mayStart: true, items: [item] }))
      .mockResolvedValueOnce(fail('Match checks unavailable'));
    getStartSettings.mockResolvedValue(ok({ competitionId: 'competition-a', relayNumber: 1, mode: 'ADVISORY' }));
    render(<RelayReadinessPanel competitionId="competition-a" relayNumber={1} phase="SIGHTING" lanes={lanes} />);
    fireEvent.change(await screen.findByLabelText('Official name'), { target: { value: 'Range Officer' } });
    expect(await screen.findByRole('button', { name: 'Confirm' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Check target mode'), { target: { value: 'MATCH' } });
    expect(await screen.findByText('Match checks unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Official name')).toHaveValue('Range Officer');
  });

  it('reloads on a refresh signal and keeps the official, the statement and the checked phase', async () => {
    let mode: RelayStartSettingsDto['mode'] = 'ADVISORY';
    assess.mockImplementation(async () => ok({ mode, ready: false, mayStart: true, items: [item] }));
    getStartSettings.mockImplementation(async () => ok({ competitionId: 'competition-a', relayNumber: 1, mode }));
    const { rerender } = render(
      <RelayReadinessPanel
        competitionId="competition-a"
        relayNumber={1}
        phase="SIGHTING"
        lanes={lanes}
        refreshSignal={0}
      />,
    );
    expect(await screen.findByText(/START uses relay 1 in advisory mode/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Range Officer' } });
    fireEvent.change(screen.getByLabelText('Audit statement'), { target: { value: 'Draft statement' } });
    fireEvent.change(screen.getByLabelText('Check target mode'), { target: { value: 'MATCH' } });
    await waitFor(() => expect(assess).toHaveBeenCalledTimes(2));
    mode = 'REQUIRED';

    rerender(
      <RelayReadinessPanel
        competitionId="competition-a"
        relayNumber={1}
        phase="SIGHTING"
        lanes={lanes}
        refreshSignal={1}
      />,
    );

    expect(await screen.findByText(/START uses relay 1 in required mode/)).toBeInTheDocument();
    expect(assess).toHaveBeenCalledTimes(3);
    expect(assess).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'MATCH' }));
    expect(screen.getByLabelText('Official name')).toHaveValue('Range Officer');
    expect(screen.getByLabelText('Audit statement')).toHaveValue('Draft statement');
    expect(screen.getByLabelText('Check target mode')).toHaveValue('MATCH');
  });
});
