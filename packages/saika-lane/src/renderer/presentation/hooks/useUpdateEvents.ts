// SPDX-License-Identifier: MIT
import { useEffect } from 'react';

import { useUpdateStore } from '@/renderer/presentation/stores/updateStore';
import { latestOf, subscribeThenQuery } from '@/renderer/presentation/utils/subscribeThenQuery';
import { updateService } from '@/renderer/services/updateService';

/** Reads the update state and follows its events; a failed read waits for the next event. */
export function useUpdateEvents(): void {
  useEffect(
    () =>
      subscribeThenQuery(
        window.electronAPI.on.updateStateChanged,
        updateService.getUpdateState,
        latestOf(
          (state) => useUpdateStore.getState().setState(state),
          () => undefined,
        ),
      ),
    [],
  );
}
