// SPDX-License-Identifier: Apache-2.0
import { useAppUpdate, type AppUpdate, type AppUpdateSource } from '@sasakiuri/saika-updater/renderer';
import { useMemo } from 'react';
import { useEventBus } from '@/renderer/events/EventBusProvider';
import { updaterService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';

/** The application update state and its check and install commands, following `appUpdateStateChanged`. */
export function useAppUpdater(): AppUpdate {
  const bus = useEventBus();
  const source = useMemo<AppUpdateSource>(
    () => ({
      onChange: (listener) => bus.subscribe('appUpdateStateChanged', listener),
      getState: async () => unwrap(await updaterService.getUpdateState()),
      check: async () => unwrap(await updaterService.checkForUpdates()),
      install: async () => {
        unwrap(await updaterService.quitAndInstall(), 'Failed to install the update');
      },
    }),
    [bus],
  );
  return useAppUpdate(source);
}
