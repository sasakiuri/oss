// SPDX-License-Identifier: Apache-2.0
/** Manages target connection commands and subscribes to connection status changes. */

import { useCallback } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useConnectionStore } from '@/renderer/presentation/stores/connectionStore';
import { connectionService } from '@/renderer/services/connectionService';
import { ServiceError } from '@/renderer/services/createServiceMethod';
import type { ConnectionStatus, TargetManufacturer } from '@/shared/ipc/contracts';

/**
 * Return type of the useConnection hook
 */
export interface UseConnectionResult {
  /** Connection status */
  status: ConnectionStatus;
  /** Resolves `false` if the connection failed or was already superseded when the reply arrived. */
  connect: (
    portName: string,
    manufacturer: TargetManufacturer,
    deviceId?: string,
    baudRate?: number,
  ) => Promise<boolean>;
  /** Disconnect action */
  disconnect: () => Promise<void>;
  /** Connection in-progress flag */
  isConnecting: boolean;
  /** Disconnection in-progress flag */
  isDisconnecting: boolean;
  /** Error message (null when no error) */
  error: string | null;
  /** Clear error action */
  clearError: () => void;
}

function toErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ServiceError) return err.message;
  return fallback;
}

export function useConnection(): UseConnectionResult {
  const status = useConnectionStore((state) => state.status);
  const connectionId = useConnectionStore((state) => state.connectionId);
  const setConnection = useConnectionStore((state) => state.setConnection);
  const disconnectStore = useConnectionStore((state) => state.disconnect);

  const connecting = useAsyncAction(
    async (port: string, mfr: TargetManufacturer, deviceId?: string, baudRate?: number) => {
      const before = useConnectionStore.getState();
      const result = await connectionService.connect({
        portName: port,
        manufacturer: mfr,
        deviceId,
        baudRate,
      });
      // Status events can arrive before the IPC reply, including a loss of this very connection.
      const current = useConnectionStore.getState();
      if (current !== before) {
        if (current.connectionId !== result.connectionId) return false;
        if (current.deviceId !== null) return true;
      }
      setConnection(result.connectionId, deviceId);
      return true;
    },
    { errorMessage: 'An error occurred while connecting' },
  );

  const disconnecting = useAsyncAction(
    async () => {
      if (!connectionId) return;
      await connectionService.disconnect({ connectionId });
      if (useConnectionStore.getState().connectionId === connectionId) disconnectStore();
    },
    { errorMessage: 'An error occurred while disconnecting' },
  );

  // useConnection reports failures through `error` instead of re-throwing
  const connect = useCallback(
    async (port: string, mfr: TargetManufacturer, deviceId?: string, baudRate?: number) => {
      disconnecting.clearError();
      try {
        return await connecting.execute(port, mfr, deviceId, baudRate);
      } catch {
        // Error is already stored in connecting.error
        return false;
      }
    },
    [connecting.execute, disconnecting.clearError],
  );

  const disconnect = useCallback(async () => {
    connecting.clearError();
    try {
      await disconnecting.execute();
    } catch {
      // Error is already stored in disconnecting.error
    }
  }, [disconnecting.execute, connecting.clearError]);

  const clearError = useCallback(() => {
    connecting.clearError();
    disconnecting.clearError();
  }, [connecting.clearError, disconnecting.clearError]);

  const error = connecting.error
    ? toErrorMessage(connecting.error, 'An error occurred while connecting')
    : disconnecting.error
      ? toErrorMessage(disconnecting.error, 'An error occurred while disconnecting')
      : null;

  return {
    status,
    connect,
    disconnect,
    isConnecting: connecting.loading,
    isDisconnecting: disconnecting.loading,
    error,
    clearError,
  };
}
