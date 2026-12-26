// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';

import { logRendererError } from '@/renderer/presentation/stores/logStore';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { settingsService } from '@/renderer/services/settingsService';
import { errorMessage } from '@/shared/errors/errorMessage';

/** Restores the saved user preferences into the preferences store on mount. */
export function useSavedSettingsRestore(): void {
  useEffect(
    () =>
      usePreferencesStore
        .getState()
        .restoreUserPreferences(settingsService.getUserPreferences, (error) =>
          logRendererError('settings-restore-error', `Failed to load user preferences: ${errorMessage(error)}`),
        ),
    [],
  );
}
