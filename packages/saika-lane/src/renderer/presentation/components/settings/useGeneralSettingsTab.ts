// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';

import { useAudioPlayback } from '@/renderer/presentation/hooks/useAudioPlayback';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { useUpdateStore } from '@/renderer/presentation/stores/updateStore';
import { settingsService } from '@/renderer/services/settingsService';
import { errorMessage } from '@/shared/errors/errorMessage';

/** The General tab's draft, errors and commands. */
export type GeneralSettingsForm = ReturnType<typeof useGeneralSettingsTab>;

/**
 * The General tab's lane number and volume draft with its save and update action errors. The settings dialog runs
 * it, so that the draft and the errors survive tab switches. They are reset when the dialog opens and when the saved
 * lane number or volume changes; the update action error is also cleared when the update state changes.
 */
export function useGeneralSettingsTab(isOpen: boolean) {
  const laneNumber = usePreferencesStore((state) => state.laneNumber);
  const audioVolume = usePreferencesStore((state) => state.audioVolume);
  const applyUserPreferences = usePreferencesStore((state) => state.applyUserPreferences);
  const { playTestSound } = useAudioPlayback();
  const updateState = useUpdateStore((state) => state);
  const [laneNumberInput, setLaneNumberInput] = useState(laneNumber.toString());
  const [volume, setVolume] = useState(audioVolume);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [updateActionError, setUpdateActionError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setLaneNumberInput(laneNumber.toString());
      setVolume(audioVolume);
      setSaveError(null);
      setUpdateActionError(null);
    }
  }, [isOpen, laneNumber, audioVolume]);

  useEffect(() => {
    setUpdateActionError(null);
  }, [updateState]);

  /**
   * Saves the volume, and the lane number when it is an integer of 1 or greater. The store follows only a
   * successful save. Resolves whether the preferences were saved.
   */
  const save = async (): Promise<boolean> => {
    const parsedValue = parseInt(laneNumberInput, 10);
    const isValidLaneNumber = !isNaN(parsedValue) && parsedValue > 0;
    const preferences = { ...(isValidLaneNumber ? { laneNumber: parsedValue } : {}), audioVolume: volume };
    try {
      setSaveError(null);
      await settingsService.saveUserPreferences(preferences);
    } catch (err) {
      setSaveError(errorMessage(err));
      return false;
    }
    applyUserPreferences(preferences);
    return true;
  };

  return {
    laneNumberInput,
    setLaneNumberInput,
    volume,
    setVolume,
    playTestSound,
    saveError,
    updateActionError,
    setUpdateActionError,
    save,
  };
}
