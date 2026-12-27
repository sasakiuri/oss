// SPDX-License-Identifier: Apache-2.0
import { create } from 'zustand';

import type { LaneSafetyStateDto } from '@/shared/ipc/contracts';

interface SafetyStopStore {
  state: LaneSafetyStateDto;
  /** The initial placeholder is not permission to show a firing instruction. */
  received: boolean;
  setState: (state: LaneSafetyStateDto) => void;
}

export const CLEAR_SAFETY_STATE: LaneSafetyStateDto = {
  status: 'CLEAR',
  safetyStopId: null,
  reason: null,
  stoppedBy: null,
  stoppedAt: null,
  timerSnapshot: null,
  clearedBy: null,
  clearanceReason: null,
  clearedAt: null,
};

export const useSafetyStopStore = create<SafetyStopStore>((set) => ({
  state: CLEAR_SAFETY_STATE,
  received: false,
  setState: (state) => set({ state, received: true }),
}));
