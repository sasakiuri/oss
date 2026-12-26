// SPDX-License-Identifier: Apache-2.0
import { useAppUpdate, type AppUpdateSource } from '@sasakiuri/saika-updater/renderer';
import { useEffect, useState } from 'react';

import { useAudioPlayback } from '@/renderer/presentation/hooks/useAudioPlayback';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { settingsService } from '@/renderer/services/settingsService';
import { updateService } from '@/renderer/services/updateService';
import { errorMessage } from '@/shared/errors/errorMessage';

/** The General tab's draft, errors and commands. */
export type GeneralSettingsForm = ReturnType<typeof useGeneralSettingsTab>;

/** The update procedures and event of the preload API, as the shared update hook reads them. */
const laneUpdates: AppUpdateSource = {
  onChange: (listener) => window.electronAPI.on.updateStateChanged(listener),
  getState: updateService.getUpdateState,
  check: updateService.checkForUpdates,
  install: updateService.quitAndInstall,
};

/**
 * The General tab's lane number and volume draft with its save error, and the application update state. The
 * settings dialog runs it, so that the draft and the errors survive tab switches. They are reset when the dialog
 * opens and when the saved lane number or volume changes; the update hook also replaces its failure with the next
 * update state.
 */
export function useGeneralSettingsTab(isOpen: boolean) {
  const laneNumber = usePreferencesStore((state) => state.laneNumber);
  const audioVolume = usePreferencesStore((state) => state.audioVolume);
  const applyUserPreferences = usePreferencesStore((state) => state.applyUserPreferences);
  const { playTestSound } = useAudioPlayback();
  const update = useAppUpdate(laneUpdates);
  const { clearError: clearUpdateError } = update;
  const [laneNumberInput, setLaneNumberInput] = useState(laneNumber.toString());
  const [volume, setVolume] = useState(audioVolume);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setLaneNumberInput(laneNumber.toString());
      setVolume(audioVolume);
      setSaveError(null);
      clearUpdateError();
    }
  }, [isOpen, laneNumber, audioVolume, clearUpdateError]);

  /**
   * Saves the volume, and the lane number when it is an integer of 1 or greater. The store follows only a
   * successful save. Resolves whether the preferences were saved.
   */
  const save = async (): Promise<boolean> => {
    const parsedValue = Number(laneNumberInput);
    const isValidLaneNumber = Number.isInteger(parsedValue) && parsedValue > 0;
    const preferences = { ...(isValidLaneNumber ? { laneNumber: parsedValue } : {}), audioVolume: volume };
    try {
      setSaveError(null);
      await settingsService.saveUserPreferences({ preferences });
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
    update,
    save,
  };
}
