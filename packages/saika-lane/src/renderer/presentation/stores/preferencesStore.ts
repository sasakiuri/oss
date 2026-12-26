// SPDX-License-Identifier: Apache-2.0
import { create } from 'zustand';

import type { UserPreferencesDto } from '@/shared/ipc/contracts';

/** The saved user preferences the screens use; main persists them, and no competition or session resets them. */
interface PreferencesState {
  laneNumber: number;
  /** Impact sound volume (0-100) */
  audioVolume: number;
  /** The saved competition type, highlighted in Settings > Target (null when none is saved) */
  competitionTypeId: string | null;
}

type SavedPreferences = Pick<UserPreferencesDto, keyof PreferencesState>;

interface PreferencesActions {
  /** Applies the given saved preferences; an empty competition type means none is saved. */
  applyUserPreferences: (preferences: SavedPreferences) => void;
  restoreUserPreferences: (load: () => Promise<SavedPreferences>, onError: (error: unknown) => void) => () => void;
}

function preferenceValues({ laneNumber, audioVolume, competitionTypeId }: SavedPreferences): Partial<PreferencesState> {
  return {
    ...(laneNumber !== undefined ? { laneNumber } : {}),
    ...(audioVolume !== undefined ? { audioVolume: Math.max(0, Math.min(100, Math.round(audioVolume))) } : {}),
    ...(competitionTypeId !== undefined ? { competitionTypeId: competitionTypeId || null } : {}),
  };
}

export const usePreferencesStore = create<PreferencesState & PreferencesActions>((set) => {
  // Even saving the current value takes precedence over an older startup read.
  let savedDuringRestore: Partial<PreferencesState> | undefined;
  return {
    laneNumber: 1,
    audioVolume: 50,
    competitionTypeId: null,
    applyUserPreferences: (preferences) => {
      const values = preferenceValues(preferences);
      if (savedDuringRestore) Object.assign(savedDuringRestore, values);
      set(values);
    },
    restoreUserPreferences: (load, onError) => {
      const saved: Partial<PreferencesState> = {};
      savedDuringRestore = saved;
      function cancel() {
        if (savedDuringRestore === saved) savedDuringRestore = undefined;
      }
      async function restore() {
        try {
          const preferences = await load();
          if (savedDuringRestore === saved) set({ ...preferenceValues(preferences), ...saved });
        } catch (error) {
          if (savedDuringRestore === saved) onError(error);
        } finally {
          cancel();
        }
      }
      void restore();
      return cancel;
    },
  };
});
