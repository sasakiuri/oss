// SPDX-License-Identifier: Apache-2.0
import { sessionService } from '@/renderer/services/sessionService';
import type { SessionMode } from '@/shared/ipc/contracts';

import { useSessionStore } from './sessionStore';

/**
 * Switches the current session to `mode` outside competition progress. Once main accepts, the next shot starts a new
 * series and the store shows the mode; a failure leaves both and rejects.
 */
export async function switchSessionMode(mode: SessionMode): Promise<void> {
  const { currentSessionId, shots } = useSessionStore.getState();
  if (!currentSessionId) throw new Error('Session has not been started');
  const seriesStartIndex = shots.length;
  await sessionService.switchMode({ sessionId: currentSessionId, mode });
  useSessionStore.getState().setCurrentSeriesStartIndex(seriesStartIndex);
  useSessionStore.getState().setMode(mode);
}
