// SPDX-License-Identifier: MIT
import { useAppUpdate, type AppUpdateSource } from '@sasakiuri/saika-updater/renderer';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { UpdateStatusPanel } from '@/renderer/presentation/components/settings/UpdateStatusPanel';
import type { AppUpdateStateDto } from '@/shared/ipc/contracts';

/** An idle update state with an update check available; `overrides` replaces single fields. */
const updateState = (overrides: Partial<AppUpdateStateDto> = {}): AppUpdateStateDto => ({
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
});

/** Renders the panel with the shared update hook reading `state` from a source whose commands are mocks. */
function renderPanel(state: AppUpdateStateDto) {
  const updates: AppUpdateSource = {
    onChange: () => () => undefined,
    getState: async () => state,
    check: vi.fn(async () => state),
    install: vi.fn(async () => undefined),
  };
  function Panel() {
    return <UpdateStatusPanel update={useAppUpdate(updates)} />;
  }
  return { ...render(<Panel />), updates };
}

describe('UpdateStatusPanel', () => {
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

  it('shows the download progress, target, last check and release notes', async () => {
    const lastCheckedAt = '2026-04-23T00:00:00.000Z';
    const { container } = renderPanel(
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

    expect(await screen.findByText('Current Version: 0.2.1')).toBeInTheDocument();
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

  it('formats byte counts up to gigabytes and clamps the progress bar', async () => {
    const { container } = renderPanel(
      updateState({
        status: 'downloading',
        downloadPercent: 120,
        transferredBytes: 512,
        totalBytes: 1.5 * 1024 ** 3,
      }),
    );

    expect(await screen.findByText('120.0% (512 B / 1.5 GB)')).toBeInTheDocument();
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
  ] as Array<[Partial<AppUpdateStateDto>, string]>)('describes %o as "%s"', async (overrides, text) => {
    renderPanel(updateState(overrides));

    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('shows the updater error in its own alert style', async () => {
    renderPanel(updateState({ status: 'error', errorMessage: 'network down' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('network down');
    expect(alert.className).toBe('mt-3 rounded border border-red-500/60 bg-red-500/10 p-3 text-sm text-red-300');
    expect(alert).toHaveAttribute('aria-live', 'polite');
    expect(alert).toHaveAttribute('aria-atomic', 'true');
  });

  it('summarizes a multi-line updater error and keeps the full text under Technical details', async () => {
    const message = 'Download failed\nError: net::ERR_CONNECTION_RESET\n    at ClientRequest.onError';
    renderPanel(updateState({ status: 'error', errorMessage: message }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/^Download failed$/);
    fireEvent.click(screen.getByText('Technical details'));
    expect(screen.getByText(/ERR_CONNECTION_RESET/).textContent).toBe(message);
  });

  it('shows Restart & Install when a downloaded update is available', async () => {
    const { updates } = renderPanel(downloadedUpdate);

    fireEvent.click(await screen.findByText('Restart & Install'));

    await waitFor(() => {
      expect(updates.install).toHaveBeenCalledTimes(1);
    });
  });

  it('checks for updates without disabling the buttons while the check runs', async () => {
    const { updates } = renderPanel(updateState());
    vi.mocked(updates.check).mockReturnValue(new Promise(() => undefined));
    const button = screen.getByText('Check for Updates');
    await waitFor(() => expect(updates.check).not.toHaveBeenCalled());

    fireEvent.click(button);

    expect(updates.check).toHaveBeenCalledTimes(1);
    expect(button).toBeEnabled();
  });
});
