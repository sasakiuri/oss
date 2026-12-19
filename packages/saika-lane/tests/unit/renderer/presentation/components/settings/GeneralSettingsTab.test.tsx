// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GeneralSettingsTab } from '@/renderer/presentation/components/settings/GeneralSettingsTab';
import { useGeneralSettingsTab } from '@/renderer/presentation/components/settings/useGeneralSettingsTab';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { settingsService } from '@/renderer/services/settingsService';
import { updateService } from '@/renderer/services/updateService';
import type { AppUpdateStateDto } from '@/shared/ipc/contracts';

import { emit } from '../../../../../helpers/mockElectronAPI';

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

vi.mock('@/renderer/services/settingsService', () => ({
  settingsService: { saveUserPreferences: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('@/renderer/services/updateService', () => ({
  updateService: {
    getUpdateState: vi.fn().mockResolvedValue(updateState()),
    checkForUpdates: vi.fn().mockResolvedValue(updateState({ status: 'checking', canCheckForUpdates: false })),
    quitAndInstall: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockSaveUserPreferences = vi.mocked(settingsService.saveUserPreferences);
const mockCheckForUpdates = vi.mocked(updateService.checkForUpdates);
const mockQuitAndInstall = vi.mocked(updateService.quitAndInstall);

vi.mock('lucide-react', () => ({
  Volume2: ({ size, ...props }: { size?: number } & Record<string, unknown>) => (
    <svg data-testid="volume2-icon" width={size} height={size} {...props} />
  ),
}));

const mockPlayTestSound = vi.fn();
vi.mock('@/renderer/presentation/hooks/useAudioPlayback', () => ({
  useAudioPlayback: () => ({
    playShotSound: vi.fn(),
    playTestSound: mockPlayTestSound,
  }),
}));

const mockOnClose = vi.fn();

/** The tab with its form, as the open settings dialog runs it. */
function GeneralTab() {
  const general = useGeneralSettingsTab(true);
  return <GeneralSettingsTab general={general} onClose={mockOnClose} />;
}

describe('GeneralSettingsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 1 });
  });

  describe('application update section', () => {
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

    it('shows a failed Restart & Install', async () => {
      vi.mocked(updateService.getUpdateState).mockResolvedValueOnce(downloadedUpdate);
      mockQuitAndInstall.mockRejectedValueOnce(new Error('Install blocked'));
      render(<GeneralTab />);

      fireEvent.click(await screen.findByText('Restart & Install'));

      expect(await screen.findByRole('alert')).toHaveTextContent('Install blocked');
    });

    it('displays the application update section on the General tab', async () => {
      render(<GeneralTab />);

      expect(screen.getByText('Application Update')).toBeInTheDocument();
      expect(screen.getByText('Current Version: 0.1.0')).toBeInTheDocument();
      expect(await screen.findByText('Current Version: 0.2.1')).toBeInTheDocument();
    });

    it('triggers an update check from the General tab', async () => {
      mockCheckForUpdates.mockResolvedValueOnce(updateState({ status: 'checking', canCheckForUpdates: false }));

      render(<GeneralTab />);

      const button = await screen.findByText('Check for Updates');
      await waitFor(() => {
        expect(button).not.toBeDisabled();
      });
      fireEvent.click(button);

      await waitFor(() => {
        expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
      });
    });

    it('clears a stale manual update error after a later successful update state arrives', async () => {
      mockCheckForUpdates.mockRejectedValueOnce(new Error('IPC failed'));

      render(<GeneralTab />);

      fireEvent.click(await screen.findByText('Check for Updates'));

      expect(await screen.findByText('IPC failed')).toBeInTheDocument();

      act(() => emit('updateStateChanged', downloadedUpdate));

      expect(screen.queryByText('IPC failed')).not.toBeInTheDocument();
      expect(screen.getByText('Restart & Install')).toBeInTheDocument();
    });

    it('replaces a stale manual update error when a later updater error state arrives', async () => {
      mockCheckForUpdates.mockRejectedValueOnce(new Error('IPC failed'));

      render(<GeneralTab />);

      fireEvent.click(await screen.findByText('Check for Updates'));

      expect(await screen.findByText('IPC failed')).toBeInTheDocument();

      act(() =>
        emit(
          'updateStateChanged',
          updateState({ status: 'error', lastCheckedAt: '2026-04-23T00:00:00.000Z', errorMessage: 'network down' }),
        ),
      );

      expect(screen.queryByText('IPC failed')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('network down');
    });
  });

  describe('lane number input', async () => {
    it('displays the Lane Number label', async () => {
      render(<GeneralTab />);

      expect(await screen.findByLabelText('Lane Number')).toBeInTheDocument();
    });

    it('displays the current lane number as the input value', async () => {
      usePreferencesStore.getState().applyUserPreferences({ laneNumber: 5 });

      render(<GeneralTab />);

      const input = (await screen.findByLabelText('Lane Number')) as HTMLInputElement;
      expect(input.value).toBe('5');
    });

    it('can change the input value', async () => {
      render(<GeneralTab />);

      const input = (await screen.findByLabelText('Lane Number')) as HTMLInputElement;
      fireEvent.change(input, { target: { value: '3' } });

      expect(input.value).toBe('3');
    });

    it('displays help text', async () => {
      render(<GeneralTab />);

      expect(await screen.findByText('Please enter an integer of 1 or greater')).toBeInTheDocument();
    });
  });

  describe('test sound button', async () => {
    it('describes the shared MT-201, BPT-216, and DISAG RedDot shot volume', async () => {
      render(<GeneralTab />);

      expect(
        await screen.findByText('MT-201 / BPT-216 / DISAG RedDot shot sound volume (0% = mute)'),
      ).toBeInTheDocument();
    });

    it('displays the Test sound button', async () => {
      render(<GeneralTab />);

      expect(await screen.findByLabelText('Test sound')).toBeInTheDocument();
    });

    it('clicking the Test sound button calls playTestSound with the current volume', async () => {
      render(<GeneralTab />);

      fireEvent.click(await screen.findByLabelText('Test sound'));

      // Default audioVolume is 50
      expect(mockPlayTestSound).toHaveBeenCalledWith(50);
    });

    it('clicking the Test sound button after changing the volume slider calls with the updated volume', async () => {
      render(<GeneralTab />);

      const slider = (await screen.findByLabelText('Shot Sound Volume')) as HTMLInputElement;
      fireEvent.change(slider, { target: { value: '80' } });

      fireEvent.click(screen.getByLabelText('Test sound'));

      expect(mockPlayTestSound).toHaveBeenCalledWith(80);
    });
  });

  describe('save', () => {
    it('clicking Save saves the lane number', async () => {
      render(<GeneralTab />);

      const input = screen.getByLabelText('Lane Number') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '7' } });

      fireEvent.click(screen.getByText('Save'));

      await waitFor(() => {
        expect(usePreferencesStore.getState().laneNumber).toBe(7);
      });
    });

    it('clicking Save persists to settingsService', async () => {
      render(<GeneralTab />);

      const input = screen.getByLabelText('Lane Number') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '3' } });

      fireEvent.click(screen.getByText('Save'));

      await waitFor(() => {
        expect(mockSaveUserPreferences).toHaveBeenCalledWith({ preferences: { laneNumber: 3, audioVolume: 50 } });
      });
    });

    it('calls onClose after Save', async () => {
      render(<GeneralTab />);

      fireEvent.click(screen.getByText('Save'));

      await waitFor(() => {
        expect(mockOnClose).toHaveBeenCalledTimes(1);
      });
    });

    it.each([
      ['1.9', { audioVolume: 50 }],
      ['1e2', { laneNumber: 100, audioVolume: 50 }],
    ] as const)('checks the complete lane number %s before saving', async (value, preferences) => {
      render(<GeneralTab />);
      fireEvent.change(screen.getByLabelText('Lane Number'), { target: { value } });
      fireEvent.click(screen.getByText('Save'));
      await waitFor(() => expect(mockOnClose).toHaveBeenCalledOnce());
      expect(mockSaveUserPreferences).toHaveBeenCalledExactlyOnceWith({ preferences });
    });

    it('does not save lane number for invalid values (0 or less), but saves volume', async () => {
      render(<GeneralTab />);

      const input = screen.getByLabelText('Lane Number') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '0' } });

      fireEvent.click(screen.getByText('Save'));

      await waitFor(() => {
        expect(mockSaveUserPreferences).toHaveBeenCalledWith({ preferences: { audioVolume: 50 } });
        expect(mockOnClose).toHaveBeenCalledTimes(1);
      });
    });

    it('does not save lane number for invalid values (string), but saves volume', async () => {
      render(<GeneralTab />);

      const input = screen.getByLabelText('Lane Number') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'abc' } });

      fireEvent.click(screen.getByText('Save'));

      await waitFor(() => {
        expect(mockSaveUserPreferences).toHaveBeenCalledWith({ preferences: { audioVolume: 50 } });
        expect(mockOnClose).toHaveBeenCalledTimes(1);
      });
    });

    it('displays an error and does not close the modal when persistence fails', async () => {
      mockSaveUserPreferences.mockRejectedValueOnce(new Error('Save failed'));

      render(<GeneralTab />);

      const input = screen.getByLabelText('Lane Number') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '5' } });

      fireEvent.click(screen.getByText('Save'));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Save failed');
        expect(mockOnClose).not.toHaveBeenCalled();
        // Store should NOT be updated on failure
        expect(usePreferencesStore.getState().laneNumber).toBe(1);
      });
    });

    it('closes the modal when saving succeeds after a persistence failure', async () => {
      mockSaveUserPreferences.mockRejectedValueOnce(new Error('Save failed'));

      render(<GeneralTab />);

      const input = screen.getByLabelText('Lane Number') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '5' } });

      fireEvent.click(screen.getByText('Save'));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Save failed');
      });

      // Fix the mock to succeed on retry
      mockSaveUserPreferences.mockResolvedValueOnce(undefined);
      fireEvent.click(screen.getByText('Save'));

      await waitFor(() => {
        expect(mockOnClose).toHaveBeenCalledTimes(1);
        expect(usePreferencesStore.getState().laneNumber).toBe(5);
      });
    });
  });
});
