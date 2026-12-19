// SPDX-License-Identifier: MIT
import { act, renderHook, waitFor } from '@testing-library/react';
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

  function pendingRead() {
    let resolve!: (prefs: { laneNumber: number; audioVolume: number; competitionTypeId?: string }) => void;
    let reject!: (reason: Error) => void;
    mockGetUserPreferences.mockReturnValueOnce(
      new Promise((ok, fail) => {
        resolve = ok;
        reject = fail;
      }),
    );
    return { resolve, reject };
  }

  it.each(['resolve', 'reject'])('ignores an earlier mount after a newer restore succeeds (%s)', async (outcome) => {
    useLogStore.getState().clearEntries();
    const old = pendingRead();
    const { unmount } = renderHook(() => useSavedSettingsRestore());
    unmount();
    mockGetUserPreferences.mockResolvedValueOnce({ laneNumber: 3, audioVolume: 75 });
    renderHook(() => useSavedSettingsRestore());
    await waitFor(() => expect(usePreferencesStore.getState().laneNumber).toBe(3));
    await act(async () => {
      if (outcome === 'resolve') old.resolve({ laneNumber: 8, audioVolume: 90 });
      else old.reject(new Error('stale read'));
    });
    expect(usePreferencesStore.getState()).toMatchObject({ laneNumber: 3, audioVolume: 75 });
    expect(useLogStore.getState().entries).toHaveLength(0);
  });

  it('restores only untouched preferences when settings were saved during the read', async () => {
    const load = pendingRead();
    renderHook(() => useSavedSettingsRestore());
    // A successful save can explicitly choose the initial lane number.
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 1, audioVolume: 24 });
    await act(async () => load.resolve({ laneNumber: 12, audioVolume: 50, competitionTypeId: 'P25' }));
    expect(usePreferencesStore.getState()).toMatchObject({ laneNumber: 1, audioVolume: 24, competitionTypeId: 'P25' });
  });

  it('does not overwrite the hydrated discipline with a saved preference', async () => {
    useSessionStore.setState({ discipline: 'BEAM_RIFLE_10M' });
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
