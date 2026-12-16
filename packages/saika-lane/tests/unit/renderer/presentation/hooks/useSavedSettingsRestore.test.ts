// SPDX-License-Identifier: MIT
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSavedSettingsRestore } from '@/renderer/presentation/hooks/useSavedSettingsRestore';
import { useLogStore } from '@/renderer/presentation/stores/logStore';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { settingsService } from '@/renderer/services/settingsService';

vi.mock('@/renderer/services/settingsService', () => ({
  settingsService: {
    getUserPreferences: vi.fn(),
  },
}));

const mockGetUserPreferences = settingsService.getUserPreferences as ReturnType<typeof vi.fn>;

describe('useSavedSettingsRestore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.getState().resetSession();
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 1 });
  });

  it('does not overwrite the hydrated discipline with a saved preference', async () => {
    useSessionStore.getState().setDiscipline('BEAM_RIFLE_10M');
    mockGetUserPreferences.mockResolvedValue({
      discipline: 'AIR_RIFLE_10M',
    });

    renderHook(() => useSavedSettingsRestore());

    await waitFor(() => {
      expect(mockGetUserPreferences).toHaveBeenCalled();
      expect(useSessionStore.getState().discipline).toBe('BEAM_RIFLE_10M');
    });
  });

  it('applies saved laneNumber to sessionStore', async () => {
    mockGetUserPreferences.mockResolvedValue({
      laneNumber: 3,
    });

    renderHook(() => useSavedSettingsRestore());

    await waitFor(() => {
      expect(usePreferencesStore.getState().laneNumber).toBe(3);
    });
  });

  it('does not crash when getUserPreferences fails', async () => {
    mockGetUserPreferences.mockRejectedValue(new Error('storage failure'));
    useLogStore.getState().clearEntries();

    renderHook(() => useSavedSettingsRestore());

    await waitFor(() => {
      expect(useLogStore.getState().entries).toHaveLength(1);
    });
    const entry = useLogStore.getState().entries[0]!;
    expect(entry.level).toBe('error');
    expect(entry.message).toContain('Failed to load user preferences:');
    expect(entry.message).toContain('storage failure');
    expect(entry.source).toBe('renderer');
  });

  it('applies saved audioVolume to sessionStore', async () => {
    mockGetUserPreferences.mockResolvedValue({
      audioVolume: 75,
    });

    renderHook(() => useSavedSettingsRestore());

    await waitFor(() => {
      expect(usePreferencesStore.getState().audioVolume).toBe(75);
    });
  });

  it('does not change sessionStore when discipline is undefined', async () => {
    const initialDiscipline = useSessionStore.getState().discipline;
    mockGetUserPreferences.mockResolvedValue({});

    renderHook(() => useSavedSettingsRestore());

    await waitFor(() => {
      expect(mockGetUserPreferences).toHaveBeenCalled();
    });

    expect(useSessionStore.getState().discipline).toBe(initialDiscipline);
  });
});
