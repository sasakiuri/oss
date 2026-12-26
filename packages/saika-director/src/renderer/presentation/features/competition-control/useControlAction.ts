// SPDX-License-Identifier: Apache-2.0
import { useCallback } from 'react';
import { create } from 'zustand';

import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { errorMessage } from '@/renderer/services/serviceError';

// A dispatched command outlives its screen. Never save a busy flag across restarts.
// Emergency STOP has a separate channel and never waits for this guard.
const useRunningAction = create<{ name: string | null }>(() => ({ name: null }));

export function useControlAction(refresh: () => Promise<void>) {
  const busyAction = useRunningAction((state) => state.name);
  const notify = useNotificationStore((state) => state.addNotification);
  const runAction = useCallback(
    async (name: string, action: () => Promise<void>) => {
      if (useRunningAction.getState().name !== null) return;
      useRunningAction.setState({ name });
      try {
        await action();
      } catch (error) {
        notify('error', errorMessage(error));
      }
      try {
        await refresh();
      } catch (error) {
        notify('error', 'Control refresh failed: ' + errorMessage(error));
      } finally {
        useRunningAction.setState({ name: null });
      }
    },
    [notify, refresh],
  );
  return { busyAction, runAction };
}
