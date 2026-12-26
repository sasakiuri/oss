// SPDX-License-Identifier: Apache-2.0
import type { ShotTimingSettings } from '@sasakiuri/saika-protocol/ShotTimingSettings';
import { useState } from 'react';

import { useBusyAction } from '@/renderer/presentation/hooks/useBusyAction';
import { useLoadedValue } from '@/renderer/presentation/hooks/useLoadedValue';
import { timedTargetService } from '@/renderer/services/timedTargetService';
import { errorMessage } from '@/shared/errors/errorMessage';

/**
 * The shot timing settings, read on mount and edited in place, and their save. A save also starts a new timing
 * profile panel (`profileGeneration`). Editing and saving need the settings, so a failed read stays the only error.
 */
export function useShotTimingSettingsPanel() {
  const settings = useLoadedValue(() => timedTargetService.getTimingSettings(), []);
  const { busy, error, setError, run } = useBusyAction();
  const [saved, setSaved] = useState(false);
  const [profileGeneration, setProfileGeneration] = useState(0);

  const edit = (value: ShotTimingSettings) => {
    settings.set(value);
    setSaved(false);
  };
  const save = async () => {
    const current = settings.value;
    if (!current) return;
    setSaved(false);
    await run(async () => {
      settings.set(await timedTargetService.setTimingSettings(current));
      setSaved(true);
      setProfileGeneration((value) => value + 1);
    });
  };
  /** Takes the settings a timing profile applied. */
  const applyProfileSettings = (value: ShotTimingSettings) => {
    settings.set(value);
    setSaved(false);
    setError(null);
  };

  const readError = settings.error === null ? null : errorMessage(settings.error);
  return {
    settings: settings.value,
    busy,
    error: error ?? readError,
    saved,
    profileGeneration,
    edit,
    save,
    applyProfileSettings,
  };
}
