// SPDX-License-Identifier: Apache-2.0
import { create } from 'zustand';

import type { MqttStatus } from '@/shared/ipc/contracts';

interface MqttState {
  status: MqttStatus['status'];
  /** The error main reports with the status, or why reading it failed (null when none). */
  error: string | null;
  /** Counts applied statuses, so a view can tell whether its own message is older than the status. */
  revision: number;
}

interface MqttActions {
  /** Applies a status, as main reports it or as a command of the MQTT tab moves it, with its error. */
  applyStatus: (next: Pick<MqttStatus, 'status' | 'error'>) => void;
}

const initialState: MqttState = {
  status: 'disconnected',
  error: null,
  revision: 0,
};

/** The MQTT connection status the Lane follows (useMqttStatusEvents) for every view. */
export const useMqttStore = create<MqttState & MqttActions>((set) => ({
  ...initialState,

  applyStatus: ({ status, error }) => set((state) => ({ status, error: error ?? null, revision: state.revision + 1 })),
}));
