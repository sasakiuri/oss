// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingsTargetTab } from '@/renderer/presentation/components/settings/SettingsTargetTab';
import { useCompetitionStateEvents } from '@/renderer/presentation/hooks/useCompetitionStateEvents';
import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { settingsService } from '@/renderer/services/settingsService';

import { emit } from '../../../../../helpers/mockElectronAPI';

// ============================================================
// Mocks
// ============================================================

const mockStartCompetition = vi.fn().mockResolvedValue({ competitionId: 'comp-1', sessionId: 'session-1' });
const mockStartStage = vi.fn().mockResolvedValue({ sessionId: 'session-1' });
const mockGetCompetitionTypes = vi.fn().mockResolvedValue([
  { id: 'AR60', name: '10m Air Rifle 60 shots' },
  { id: 'AP60', name: '10m Air Pistol 60 shots' },
  { id: 'BR60S', name: 'BR 60S Qualification' },
  { id: 'BP60', name: 'BP 60 Qualification' },
]);

vi.mock('@/renderer/services/competitionService', () => ({
  competitionService: {
    startCompetition: (...args: unknown[]) => mockStartCompetition(...args),
    startStage: (...args: unknown[]) => mockStartStage(...args),
    getCompetitionTypes: () => mockGetCompetitionTypes(),
    startNextSeries: vi.fn(),
    endStage: vi.fn(),
    advanceStage: vi.fn(),
    finishCompetition: vi.fn(),
    getCompetitionState: vi.fn(),
  },
}));

vi.mock('@/renderer/services/settingsService', () => ({
  settingsService: {
    saveUserPreferences: vi.fn().mockResolvedValue(undefined),
    getUserPreferences: vi.fn().mockResolvedValue({ laneNumber: 1 }),
    saveConnectionSettings: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockSaveUserPreferences = vi.mocked(settingsService.saveUserPreferences);

// ============================================================
// Tests
// ============================================================

describe('SettingsTargetTab', () => {
  beforeEach(() => {
    useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
    vi.clearAllMocks();
    mockStartCompetition.mockResolvedValue({ competitionId: 'comp-1', sessionId: 'session-1' });
    mockStartStage.mockResolvedValue({ sessionId: 'session-1' });
    mockGetCompetitionTypes.mockResolvedValue([
      { id: 'AR60', name: '10m Air Rifle 60 shots' },
      { id: 'AP60', name: '10m Air Pistol 60 shots' },
      { id: 'BR60S', name: 'BR 60S Qualification' },
      { id: 'BP60', name: 'BP 60 Qualification' },
    ]);
  });

  describe('rendering', () => {
    it('dynamically displays competition type buttons', async () => {
      render(<SettingsTargetTab />);

      await waitFor(() => {
        expect(screen.getByText('10m Air Rifle 60 shots')).toBeInTheDocument();
        expect(screen.getByText('10m Air Pistol 60 shots')).toBeInTheDocument();
        expect(screen.getByText('BR 60S Qualification')).toBeInTheDocument();
        expect(screen.getByText('BP 60 Qualification')).toBeInTheDocument();
      });
    });

    it('all buttons are button elements', async () => {
      render(<SettingsTargetTab />);

      await waitFor(() => {
        const buttons = screen.getAllByRole('button');
        expect(buttons).toHaveLength(4);
      });
    });

    it('does not display buttons when competition type retrieval fails', async () => {
      mockGetCompetitionTypes.mockRejectedValueOnce(new Error('Failed'));

      render(<SettingsTargetTab />);

      // Wait for useEffect to settle
      await act(async () => {});

      expect(screen.queryAllByRole('button')).toHaveLength(0);
    });
  });

  describe('event selection', () => {
    it('clicking an event calls startCompetition + startStage', async () => {
      render(<SettingsTargetTab />);

      await waitFor(() => {
        expect(screen.getByText('BR 60S Qualification')).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText('BR 60S Qualification'));
      });

      await waitFor(() => {
        expect(mockStartCompetition).toHaveBeenCalledWith({ competitionTypeId: 'BR60S' });
        expect(mockStartStage).toHaveBeenCalledWith({ competitionId: 'comp-1' });
      });
    });

    it('clicking an event calls saveUserPreferences', async () => {
      render(<SettingsTargetTab />);

      await waitFor(() => {
        expect(screen.getByText('BP 60 Qualification')).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText('BP 60 Qualification'));
      });

      await waitFor(() => {
        expect(mockSaveUserPreferences).toHaveBeenCalledWith({
          preferences: { competitionTypeId: 'BP60' },
        });
      });
    });

    it('competition starts successfully even when save fails', async () => {
      mockSaveUserPreferences.mockRejectedValueOnce(new Error('Save failed'));

      render(<SettingsTargetTab />);

      await waitFor(() => {
        expect(screen.getByText('BR 60S Qualification')).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText('BR 60S Qualification'));
      });

      await waitFor(() => {
        expect(mockStartCompetition).toHaveBeenCalled();
        expect(mockStartStage).toHaveBeenCalled();
      });
    });
  });

  describe('saved competition type', () => {
    function TabWithCompetitionEvents() {
      useCompetitionStateEvents();
      return <SettingsTargetTab />;
    }

    beforeEach(() => {
      useCompetitionStore.getState().resetCompetition();
      usePreferencesStore.getState().applyUserPreferences({ competitionTypeId: 'AR60' });
      mockStartCompetition.mockImplementation(async ({ competitionTypeId }: { competitionTypeId: string }) => {
        emit('competitionStateChanged', {
          id: 'comp-1',
          sessionId: 'session-1',
          phase: 'IDLE',
          currentStageIndex: 0,
          currentSeriesIndex: 0,
          seriesShotCount: 0,
          timer: { remainingSeconds: 900, totalSeconds: 900, formattedRemaining: '15:00', isExpired: false },
          currentStageName: competitionTypeId,
          scored: false,
          shotsPerSeries: 10,
          acc: 'DECIMAL',
          interruption: null,
          athleteTargetControl: null,
          effectiveMode: 'SIGHTING',
        });
        return { competitionId: 'comp-1', sessionId: 'session-1' };
      });
    });

    it('highlights the chosen type once it is saved, although the competition start resets the competition', async () => {
      render(<TabWithCompetitionEvents />);
      await screen.findByText('BP 60 Qualification');
      expect(screen.getByText('10m Air Rifle 60 shots')).toHaveClass('ring-2');

      await act(async () => {
        fireEvent.click(screen.getByText('BP 60 Qualification'));
      });

      await waitFor(() => expect(screen.getByText('BP 60 Qualification')).toBeEnabled());
      expect(screen.getByText('BP 60 Qualification')).toHaveClass('ring-2');
      expect(screen.getByText('10m Air Rifle 60 shots')).not.toHaveClass('ring-2');
    });

    it('keeps the previously saved type highlighted when saving the new one fails', async () => {
      mockSaveUserPreferences.mockRejectedValueOnce(new Error('Save failed'));
      render(<TabWithCompetitionEvents />);
      await screen.findByText('BP 60 Qualification');

      await act(async () => {
        fireEvent.click(screen.getByText('BP 60 Qualification'));
      });

      await waitFor(() => expect(screen.getByText('BP 60 Qualification')).toBeEnabled());
      expect(screen.getByText('10m Air Rifle 60 shots')).toHaveClass('ring-2');
      expect(screen.getByText('BP 60 Qualification')).not.toHaveClass('ring-2');
    });
  });

  describe('rapid click prevention', () => {
    it('cards are disabled while isApplying', async () => {
      mockStartCompetition.mockImplementation(
        () => new Promise(() => {}), // never resolves
      );

      render(<SettingsTargetTab />);

      await waitFor(() => {
        expect(screen.getByText('BR 60S Qualification')).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByText('BR 60S Qualification'));
      });

      const buttons = screen.getAllByRole('button');
      buttons.forEach((button) => {
        expect(button).toBeDisabled();
      });
    });
  });
  it.each(['unknown', 'joined', 'failed'])('disables competition type selection while %s', async (status) => {
    useDirectorMembershipStore.setState({
      membership: status === 'joined' ? { competitionId: 'remote-1', revision: 1 } : null,
      hydrated: status === 'joined',
      hydrationFailed: status === 'failed',
    });
    render(<SettingsTargetTab />);
    await screen.findByText('BR 60S Qualification');
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(
        status === 'joined'
          ? 'Competition progress is controlled by Director'
          : status === 'failed'
            ? 'Director membership could not be loaded'
            : 'Director membership is not yet available',
      );
      fireEvent.click(button);
    }
    expect(mockStartCompetition).not.toHaveBeenCalled();
    expect(mockStartStage).not.toHaveBeenCalled();
    expect(mockSaveUserPreferences).not.toHaveBeenCalled();
    act(() => {
      useDirectorMembershipStore.getState().completeHydration({ competitionId: null, revision: 2 });
    });
    expect(screen.getByText('BR 60S Qualification')).toBeEnabled();
  });
});
