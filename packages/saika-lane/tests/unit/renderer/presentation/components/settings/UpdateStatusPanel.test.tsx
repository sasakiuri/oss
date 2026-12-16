// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UpdateStatusPanel } from '@/renderer/presentation/components/settings/UpdateStatusPanel';
import { useUpdateStore } from '@/renderer/presentation/stores/updateStore';
import { updateService } from '@/renderer/services/updateService';
import type { AppUpdateStateDto } from '@/shared/ipc/contracts';

/** An idle update state with an update check available; `overrides` replaces single fields. */
const { updateState } = vi.hoisted(() => ({
  updateState: (overrides: Partial<AppUpdateStateDto> = {}): AppUpdateStateDto => ({
    status: 'idle',
    currentVersion: '0.2.1',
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
    ...overrides,
  }),
}));

vi.mock('@/renderer/services/updateService', () => ({
  updateService: {
    checkForUpdates: vi.fn().mockResolvedValue(updateState({ status: 'checking', canCheckForUpdates: false })),
    quitAndInstall: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockCheckForUpdates = vi.mocked(updateService.checkForUpdates);
const mockQuitAndInstall = vi.mocked(updateService.quitAndInstall);

describe('UpdateStatusPanel', () => {
  const onActionError = vi.fn();

  const downloadedUpdate = updateState({
    status: 'downloaded',
    targetVersion: '0.2.2',
    releaseName: 'Saika Lane 0.2.2',
    releaseDate: '2026-04-23T00:00:00.000Z',
    releaseNotes: 'Fixes',
    downloadPercent: 100,
    transferredBytes: 4096,
    totalBytes: 4096,
    bytesPerSecond: 1024,
    lastCheckedAt: '2026-04-23T00:00:00.000Z',
    canCheckForUpdates: false,
    canInstallUpdate: true,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useUpdateStore.getState().reset();
  });

  it('shows the download progress, target, last check and release notes', () => {
    const lastCheckedAt = '2026-04-23T00:00:00.000Z';
    useUpdateStore.getState().setState(
      updateState({
        status: 'downloading',
        targetVersion: '0.2.2',
        releaseName: 'Saika Lane 0.2.2',
        releaseNotes: 'Fixes',
        downloadPercent: 42.25,
        transferredBytes: 1536,
        totalBytes: 5 * 1024 * 1024,
        lastCheckedAt,
        canCheckForUpdates: false,
      }),
    );

    const { container } = render(<UpdateStatusPanel actionError={null} onActionError={onActionError} />);

    expect(screen.getByText('Current Version: 0.2.1')).toBeInTheDocument();
    expect(screen.getByText('Downloading version 0.2.2...')).toHaveClass('mt-3 text-sm text-zinc-300', {
      exact: true,
    });
    expect(screen.getByText('Target Version: 0.2.2 (Saika Lane 0.2.2)')).toBeInTheDocument();
    expect(screen.getByText('42.3% (1.5 KB / 5.0 MB)')).toBeInTheDocument();
    expect(container.querySelector('.bg-blue-500')).toHaveStyle({ width: '42.25%' });
    expect(screen.getByText(`Last Checked: ${new Date(lastCheckedAt).toLocaleString()}`)).toBeInTheDocument();
    expect(screen.getByText('Release Notes')).toBeInTheDocument();
    expect(screen.getByText('Fixes').tagName).toBe('PRE');
    expect(screen.getByRole('button', { name: 'Check for Updates' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Restart & Install' })).not.toBeInTheDocument();
  });

  it('formats byte counts up to gigabytes and clamps the progress bar', () => {
    useUpdateStore.getState().setState(
      updateState({
        status: 'downloading',
        downloadPercent: 120,
        transferredBytes: 512,
        totalBytes: 1.5 * 1024 ** 3,
      }),
    );

    const { container } = render(<UpdateStatusPanel actionError={null} onActionError={onActionError} />);

    expect(screen.getByText('120.0% (512 B / 1.5 GB)')).toBeInTheDocument();
    expect(container.querySelector('.bg-blue-500')).toHaveStyle({ width: '100%' });
    expect(screen.getByText('Downloading version unknown...')).toBeInTheDocument();
  });

  it.each([
    [{ status: 'unsupported' }, 'Auto-update is unavailable in this environment.'],
    [{ status: 'unsupported', errorMessage: 'Portable build' }, 'Portable build'],
    [{ status: 'idle' }, 'Saika Lane 0.2.1 is ready to check for updates.'],
    [{ status: 'idle', currentVersion: '' }, 'Saika Lane 0.1.0 is ready to check for updates.'],
    [{ status: 'checking' }, 'Checking GitHub Releases for a newer version...'],
    [{ status: 'available' }, 'Version unknown is available. Downloading will start automatically.'],
    [{ status: 'downloaded', targetVersion: '0.2.2' }, 'Version 0.2.2 has been downloaded and is ready to install.'],
    [{ status: 'no-update', currentVersion: '' }, 'You are already on the latest version (0.1.0).'],
    [{ status: 'error' }, 'The update could not be completed.'],
    [{ status: 'error', errorMessage: 'network down' }, 'The update could not be completed.'],
  ] as Array<[Partial<AppUpdateStateDto>, string]>)('describes %o as "%s"', (overrides, text) => {
    useUpdateStore.getState().setState(updateState(overrides));

    render(<UpdateStatusPanel actionError={null} onActionError={onActionError} />);

    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('shows the updater error in its own alert style', () => {
    useUpdateStore.getState().setState(updateState({ status: 'error', errorMessage: 'network down' }));

    render(<UpdateStatusPanel actionError={null} onActionError={onActionError} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('network down');
    expect(alert.className).toBe('mt-3 rounded border border-red-500/60 bg-red-500/10 p-3 text-sm text-red-300');
    expect(alert).toHaveAttribute('aria-live', 'polite');
    expect(alert).toHaveAttribute('aria-atomic', 'true');
  });

  it('summarizes a multi-line updater error and keeps the full text under Technical details', () => {
    const message = 'Download failed\nError: net::ERR_CONNECTION_RESET\n    at ClientRequest.onError';
    useUpdateStore.getState().setState(updateState({ status: 'error', errorMessage: message }));

    render(<UpdateStatusPanel actionError={null} onActionError={onActionError} />);

    expect(screen.getByRole('alert')).toHaveTextContent(/^Download failed$/);
    fireEvent.click(screen.getByText('Technical details'));
    expect(screen.getByText(/ERR_CONNECTION_RESET/).textContent).toBe(message);
  });

  it('shows Restart & Install when a downloaded update is available', async () => {
    useUpdateStore.getState().setState(downloadedUpdate);

    render(<UpdateStatusPanel actionError={null} onActionError={onActionError} />);

    fireEvent.click(await screen.findByText('Restart & Install'));

    await waitFor(() => {
      expect(mockQuitAndInstall).toHaveBeenCalledTimes(1);
    });
  });

  it('does not let a stale checkForUpdates response overwrite a newer update event state', async () => {
    let resolveCheckForUpdates: ((state: AppUpdateStateDto) => void) | null = null;

    mockCheckForUpdates.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCheckForUpdates = resolve;
      }),
    );

    render(<UpdateStatusPanel actionError={null} onActionError={onActionError} />);

    fireEvent.click(await screen.findByText('Check for Updates'));

    await waitFor(() => {
      expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
    });

    act(() => {
      useUpdateStore.getState().setState(downloadedUpdate);
    });

    expect(screen.getByText('Restart & Install')).toBeInTheDocument();

    await act(async () => {
      resolveCheckForUpdates?.(
        updateState({
          status: 'available',
          targetVersion: '0.2.2',
          releaseName: 'Saika Lane 0.2.2',
          releaseDate: '2026-04-23T00:00:00.000Z',
          releaseNotes: 'Fixes',
          lastCheckedAt: '2026-04-23T00:00:00.000Z',
          canCheckForUpdates: false,
        }),
      );
      await Promise.resolve();
    });

    expect(screen.getByText('Restart & Install')).toBeInTheDocument();
  });
});
