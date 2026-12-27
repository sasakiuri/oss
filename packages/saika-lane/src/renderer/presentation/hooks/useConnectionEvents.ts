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
      const current = useConnectionStore.getState();
      const replaced = current.connectionId !== null && current.connectionId !== event.connectionId;
      if (event.status === 'connected') {
        if (!event.manufacturer) {
          return;
        }
        dismissUnexpectedDisconnect();
        // An older event format may omit the device. Never inherit it from another connection.
        const deviceId = event.deviceId === undefined && !replaced ? current.deviceId : event.deviceId;
        setConnection(event.connectionId, deviceId ?? undefined);
      } else {
        if (replaced) return;
        disconnectStore();
        if (event.reason !== USER_DISCONNECT_REASON) {
          showUnexpectedDisconnect(event.reason);
        }
      }
    });
    return () => unsubscribe();
  }, [setConnection, disconnectStore, showUnexpectedDisconnect, dismissUnexpectedDisconnect]);
}
