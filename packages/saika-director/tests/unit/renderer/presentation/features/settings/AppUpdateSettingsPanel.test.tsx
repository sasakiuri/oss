// SPDX-License-Identifier: Apache-2.0
import { updaterService } from '@/renderer/services';
import type { AppUpdateStateDto } from '@sasakiuri/saika-updater';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ElectronEventBus } from '@/renderer/events/ElectronEventBus';
import { EventBusProvider } from '@/renderer/events/EventBusProvider';
import { AppUpdateSettingsPanel } from '@/renderer/presentation/features/settings/AppUpdateSettingsPanel';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

const subscription = { unsubscribe: vi.fn(), listener: null as null | ((state: AppUpdateStateDto) => void) };

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const mocks = vi.mocked(updaterService, true);

const state: AppUpdateStateDto = {
  status: 'idle',
  currentVersion: '0.3.0',
  targetVersion: null,
  releaseName: null,
  releaseDate: null,
  releaseNotes: null,
  downloadPercent: null,
  transferredBytes: null,
  totalBytes: null,
  bytesPerSecond: null,
  lastCheckedAt: null,
  errorMessage: null,
  canCheckForUpdates: true,
  canInstallUpdate: false,
};
const emit = (change: Partial<AppUpdateStateDto>) => act(() => subscription.listener!({ ...state, ...change }));
const renderPanel = () =>
  render(
    <EventBusProvider bus={new ElectronEventBus()}>
      <AppUpdateSettingsPanel />
    </EventBusProvider>,
  );

describe('application update settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        appVersion: '0.3.0',
        on: {
          appUpdateStateChanged: (listener: (next: AppUpdateStateDto) => void) => {
            subscription.listener = listener;
            return subscription.unsubscribe;
          },
        },
      },
    });
    mocks.getUpdateState.mockResolvedValue(ok(state));
    mocks.checkForUpdates.mockResolvedValue(ok({ ...state, status: 'checking', canCheckForUpdates: false }));
    mocks.quitAndInstall.mockResolvedValue({ success: true });
  });

  it('shows the current version and disables updates in development builds', async () => {
    mocks.getUpdateState.mockResolvedValue(
      ok({
        ...state,
        status: 'unsupported',
        canCheckForUpdates: false,
        errorMessage: 'Auto-update is available only in packaged releases.',
      }),
    );
    const { unmount } = renderPanel();
    expect(await screen.findByText('Auto-update is available only in packaged releases.')).toBeVisible();
    expect(screen.getByText('Current version: 0.3.0')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Restart and install' })).not.toBeInTheDocument();
    unmount();
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  });

  it('shows check, download progress and readiness without installing automatically', async () => {
    renderPanel();
    const check = screen.getByRole('button', { name: 'Check for updates' });
    await waitFor(() => expect(check).toBeEnabled());
    fireEvent.click(check);
    expect(await screen.findByText('Checking for updates…')).toBeVisible();
    expect(check).toBeDisabled();
    emit({ status: 'downloading', downloadPercent: 42.4, targetVersion: '0.3.1', canCheckForUpdates: false });
    expect(screen.getByText('Downloading update… 42%')).toBeVisible();
    expect(screen.getByText('Update version: 0.3.1')).toBeVisible();
    emit({ status: 'downloaded', targetVersion: '0.3.1', canCheckForUpdates: false, canInstallUpdate: true });
    expect(mocks.quitAndInstall).not.toHaveBeenCalled();
    expect(screen.getByText(/Restarting stops competition control and Lane connections/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Restart and install' }));
    await waitFor(() => expect(mocks.quitAndInstall).toHaveBeenCalledOnce());
  });

  it('displays update errors and allows another check', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled());
    emit({ status: 'error', errorMessage: 'The update server is unavailable' });
    expect(screen.getByRole('alert')).toHaveTextContent('The update server is unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText('Checking for updates…')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows an installation error and keeps the retry control available', async () => {
    mocks.quitAndInstall.mockResolvedValue(fail('Install could not start'));
    renderPanel();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled());
    emit({ status: 'downloaded', targetVersion: '0.3.1', canInstallUpdate: true });
    fireEvent.click(screen.getByRole('button', { name: 'Restart and install' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Install could not start');
    expect(screen.getByRole('button', { name: 'Restart and install' })).toBeEnabled();
  });

  it('keeps a newer pushed state when an initial query finishes late', async () => {
    let resolveQuery!: (response: Awaited<ReturnType<typeof mocks.getUpdateState>>) => void;
    mocks.getUpdateState.mockReturnValue(
      new Promise((resolve) => {
        resolveQuery = resolve;
      }),
    );
    renderPanel();
    emit({ status: 'downloading', downloadPercent: 65, targetVersion: '0.3.1', canCheckForUpdates: false });
    await act(async () => resolveQuery(ok(state)));
    expect(screen.getByText('Downloading update… 65%')).toBeVisible();
  });

  it('shows a failed or rejected initial query and clears it when a state is pushed', async () => {
    mocks.getUpdateState.mockResolvedValueOnce(fail('Update state unavailable', 'ERROR'));
    const { unmount } = renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Update state unavailable$/);
    emit({ status: 'idle' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    unmount();

    mocks.getUpdateState.mockRejectedValueOnce(new Error('IPC closed'));
    renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^IPC closed$/);
  });

  it('shows a failed check and the fallback text of an installation failure without a message', async () => {
    mocks.checkForUpdates.mockResolvedValue(fail('Update feed rejected the request', 'ERROR'));
    mocks.quitAndInstall.mockResolvedValue({ success: false });
    renderPanel();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Update feed rejected the request$/);

    emit({ status: 'downloaded', targetVersion: '0.3.1', canInstallUpdate: true });
    fireEvent.click(screen.getByRole('button', { name: 'Restart and install' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Failed to install the update$/);
  });

  it('drops a check result when a newer state was pushed meanwhile', async () => {
    let resolveCheck!: (response: Awaited<ReturnType<typeof mocks.checkForUpdates>>) => void;
    mocks.checkForUpdates.mockReturnValue(
      new Promise((resolve) => {
        resolveCheck = resolve;
      }),
    );
    renderPanel();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    emit({ status: 'downloading', downloadPercent: 30, targetVersion: '0.3.1', canCheckForUpdates: false });
    await act(async () => resolveCheck(ok({ ...state, status: 'checking' })));
    expect(screen.getByText('Downloading update… 30%')).toBeVisible();
  });
});
