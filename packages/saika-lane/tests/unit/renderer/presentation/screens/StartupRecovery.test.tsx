// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { StartupRecovery } from '@/renderer/presentation/screens/StartupRecovery';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { CLEAR_SAFETY_STATE, useSafetyStopStore } from '@/renderer/presentation/stores/safetyStopStore';

import { installMockElectronAPI, type MockedElectronAPI } from '../../../../helpers/mockElectronAPI';

vi.mock('@/renderer/presentation/components/SettingsModal', () => ({ SettingsModal: () => null }));

const state = {
  status: 'ERROR' as const,
  error: 'Saved run is unreadable',
  competitionId: null,
  sessionId: null,
  currentSeriesStartIndex: 0,
  canFinish: false,
};
let api: MockedElectronAPI;

beforeEach(() => {
  useSafetyStopStore.getState().setState(CLEAR_SAFETY_STATE);
  api = installMockElectronAPI();
  api.startup.setAsideSavedRun.mockResolvedValue({ success: true, data: state });
  api.competition.finishCompetition.mockResolvedValue({ success: true });
  api.settings.saveUserPreferences.mockResolvedValue({ success: true });
  useDirectorMembershipStore.setState({
    membership: { competitionId: null, revision: 1 },
    hydrated: true,
    hydrationFailed: false,
  });
});

it.each([
  ['Finish saved run', { competitionId: 'run', canFinish: true }],
  ['Set aside saved run', { canSetAside: true }],
] as const)('keeps %s available after five seconds without advertising a timeout', async (action, options) => {
  vi.useFakeTimers();
  try {
    const retry = vi.fn().mockResolvedValue(undefined);
    render(<StartupRecovery state={{ ...state, ...options }} onRetry={retry} />);
    fireEvent.click(screen.getByRole('button', { name: action }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5100);
    });
    expect(screen.queryByText(/5 seconds/)).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: action })).toBeVisible();
    expect(screen.getByText('Press Enter to confirm. Any other key cancels.')).toBeVisible();
    expect(retry).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' });
    });
    expect(retry).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('requires confirmation to set aside an unreadable saved run', async () => {
  const retry = vi.fn().mockResolvedValue(undefined);
  render(<StartupRecovery state={{ ...state, canSetAside: true }} onRetry={retry} />);
  fireEvent.click(screen.getByRole('button', { name: 'Set aside saved run' }));
  expect(api.startup.setAsideSavedRun).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  expect(api.startup.setAsideSavedRun).toHaveBeenCalledOnce();
});

it('confirms Finish in recovery without promising a type picker before Retry creates the next run', async () => {
  const retry = vi.fn().mockResolvedValue(undefined);
  render(<StartupRecovery state={{ ...state, competitionId: 'run', canFinish: true }} onRetry={retry} />);
  fireEvent.click(screen.getByRole('button', { name: 'Finish saved run' }));
  expect(screen.getByText('Finish the saved run? Recorded shots will be preserved.')).toBeInTheDocument();
  expect(api.competition.finishCompetition).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  expect(api.competition.finishCompetition).toHaveBeenCalledWith({ competitionId: 'run' });
});

it('creates only the operator-selected valid type after an unknown saved type', async () => {
  api.competition.getCompetitionTypes.mockResolvedValue({
    success: true,
    data: [
      { id: 'AR60', name: 'Air rifle' },
      { id: 'AP60', name: 'Air pistol' },
    ],
  });
  api.competition.startCompetition.mockResolvedValue({
    success: true,
    data: { competitionId: 'new', sessionId: 'session' },
  });
  const retry = vi.fn().mockResolvedValue(undefined);
  render(<StartupRecovery state={{ ...state, canChooseType: true }} onRetry={retry} />);
  await screen.findByRole('option', { name: 'Air pistol' });
  expect(api.competition.startCompetition).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Competition type'), { target: { value: 'AP60' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create competition' }));
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  expect(api.competition.startCompetition).toHaveBeenCalledWith({ competitionTypeId: 'AP60' });
  expect(api.settings.saveUserPreferences).toHaveBeenCalledWith({ preferences: { competitionTypeId: 'AP60' } });
  expect(usePreferencesStore.getState().competitionTypeId).toBe('AP60');
});

it('shows a failed competition type list by its message', async () => {
  api.competition.getCompetitionTypes.mockResolvedValue({
    success: false,
    data: null,
    error: { code: 'IPC_ERROR', message: 'Competition types are unavailable' },
  });
  render(<StartupRecovery state={{ ...state, canChooseType: true }} onRetry={vi.fn()} />);
  expect(await screen.findByText('Competition types are unavailable')).toHaveAttribute('role', 'alert');
});

it('keeps a failed finish visible while the retry runs', async () => {
  let finish!: (response: { success: true }) => void;
  api.competition.finishCompetition.mockRejectedValueOnce(new Error('Finish failed')).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const retry = vi.fn().mockResolvedValue(undefined);
  render(<StartupRecovery state={{ ...state, competitionId: 'run', canFinish: true }} onRetry={retry} />);
  fireEvent.click(screen.getByRole('button', { name: 'Finish saved run' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(await screen.findByText('Finish failed')).toHaveAttribute('role', 'alert');
  expect(retry).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Finish saved run' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Finish saved run' })).toBeDisabled());
  expect(screen.getByText('Finish failed')).toBeInTheDocument();

  finish({ success: true });
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Finish saved run' })).toBeEnabled());
  expect(screen.getByText('Finish failed')).toBeInTheDocument();
});

it('keeps a failed set-aside visible while the retry runs, then shows a newer failure', async () => {
  let answer!: (response: { success: false; error: { code: string; message: string } }) => void;
  api.startup.setAsideSavedRun
    .mockResolvedValueOnce({ success: false, error: { code: 'STORAGE_FAULT', message: 'Disk busy' } })
    .mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
  const retry = vi.fn().mockResolvedValue(undefined);
  render(<StartupRecovery state={{ ...state, canSetAside: true }} onRetry={retry} />);
  fireEvent.click(screen.getByRole('button', { name: 'Set aside saved run' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(await screen.findByText('Disk busy')).toHaveAttribute('role', 'alert');

  fireEvent.click(screen.getByRole('button', { name: 'Set aside saved run' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Set aside saved run' })).toBeDisabled());
  expect(screen.getByText('Disk busy')).toBeInTheDocument();

  answer({ success: false, error: { code: 'STORAGE_FAULT', message: 'Disk full' } });
  expect(await screen.findByText('Disk full')).toHaveAttribute('role', 'alert');
  expect(screen.queryByText('Disk busy')).not.toBeInTheDocument();
  expect(retry).not.toHaveBeenCalled();
});

it.each(['STOPPED', 'STOP_REQUEST_UNRECORDED'] as const)(
  'announces %s in recovery and keeps MQTT settings reachable until clearance',
  (status) => {
    render(<StartupRecovery state={state} onRetry={vi.fn()} />);
    act(() =>
      useSafetyStopStore
        .getState()
        .setState({ ...CLEAR_SAFETY_STATE, status, safetyStopId: 'request-1', reason: 'Emergency' }),
    );
    expect(screen.getByText('STOP')).toBeVisible();
    expect(screen.getByText('UNLOAD')).toBeVisible();
    expect(
      screen.getByText(status === 'STOP_REQUEST_UNRECORDED' ? /Stop request unrecorded/ : /Safety stop request-/),
    ).toBeVisible();
    const settings = screen.getByRole('button', { name: 'MQTT settings' });
    expect(settings).toBeEnabled();
    fireEvent.click(settings);
    expect(screen.getByText('STOP')).toBeVisible();
    act(() => useSafetyStopStore.getState().setState(CLEAR_SAFETY_STATE));
    expect(screen.queryByText('STOP')).not.toBeInTheDocument();
  },
);
