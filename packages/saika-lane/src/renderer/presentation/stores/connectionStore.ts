// SPDX-License-Identifier: Apache-2.0

import { create } from 'zustand';

import type { ConnectionStatus } from '@/shared/ipc/contracts';

interface ConnectionState {
  status: ConnectionStatus;
  /** Connection ID (null when disconnected) */
  connectionId: string | null;
  /** Connected device ID (MT201, BPT216, etc.; null when disconnected or unknown) */
  deviceId: string | null;
}

interface ConnectionActions {
  /**
   * Set connection information (called on connection)
   * @param connectionId - Connection ID
   * @param deviceId - Device ID (optional)
   */
  setConnection: (connectionId: string, deviceId?: string) => void;

  /**
   * Disconnect (reset state to initial values)
   */
  disconnect: () => void;
}

const initialState: ConnectionState = {
  status: 'disconnected',
  connectionId: null,
  deviceId: null,
};

export const useConnectionStore = create<ConnectionState & ConnectionActions>((set) => ({
  ...initialState,

  setConnection: (connectionId, deviceId) => {
    set({
      status: 'connected',
      connectionId,
      deviceId: deviceId ?? null,
    });
  },

  disconnect: () => {
    set(initialState);
  },
}));
