// SPDX-License-Identifier: MIT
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

interface PreferencesActions {
  /** Applies the given saved preferences; an empty competition type means none is saved. */
  applyUserPreferences: (
    preferences: Pick<UserPreferencesDto, 'laneNumber' | 'audioVolume' | 'competitionTypeId'>,
  ) => void;
}

export const usePreferencesStore = create<PreferencesState & PreferencesActions>((set) => ({
  laneNumber: 1,
  audioVolume: 50,
  competitionTypeId: null,

  applyUserPreferences: ({ laneNumber, audioVolume, competitionTypeId }) =>
    set({
      ...(laneNumber !== undefined ? { laneNumber } : {}),
      ...(audioVolume !== undefined ? { audioVolume: Math.max(0, Math.min(100, Math.round(audioVolume))) } : {}),
      ...(competitionTypeId !== undefined ? { competitionTypeId: competitionTypeId || null } : {}),
    }),
}));
