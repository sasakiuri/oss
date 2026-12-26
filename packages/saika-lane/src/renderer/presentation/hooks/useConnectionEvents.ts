// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';

import { useConnectionNotificationStore } from '@/renderer/presentation/stores/connectionNotificationStore';
import { useConnectionStore } from '@/renderer/presentation/stores/connectionStore';
import { USER_DISCONNECT_REASON } from '@/shared/ipc/contracts/connection.contract';

/**
 * Subscription to connection status change IPC events
 *
 * - connectionStatusChanged: Updates the store on connect/disconnect
 */
export function useConnectionEvents(): void {
  const setConnection = useConnectionStore((s) => s.setConnection);
  const disconnectStore = useConnectionStore((s) => s.disconnect);
  const showUnexpectedDisconnect = useConnectionNotificationStore((s) => s.showUnexpectedDisconnect);
  const dismissUnexpectedDisconnect = useConnectionNotificationStore((s) => s.dismiss);

  useEffect(() => {
    const unsubscribe = window.electronAPI.on.connectionStatusChanged((event) => {
      if (event.status === 'connected') {
        if (!event.manufacturer) {
          return;
        }
        dismissUnexpectedDisconnect();
        // Main's auto-connect reports the device; a connection made here already stored it.
        setConnection(event.connectionId, event.deviceId ?? useConnectionStore.getState().deviceId ?? undefined);
      } else {
        disconnectStore();
        if (event.reason !== USER_DISCONNECT_REASON) {
          showUnexpectedDisconnect(event.reason);
        }
      }
    });
    return () => unsubscribe();
  }, [setConnection, disconnectStore, showUnexpectedDisconnect, dismissUnexpectedDisconnect]);
}
