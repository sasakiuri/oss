// SPDX-License-Identifier: MIT
import { useEffect } from 'react';

import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { sessionService } from '@/renderer/services/sessionService';

/** Reads the shot history of `sessionId`; a reply after a reset or a session change is dropped. */
async function refreshShotHistory(sessionId: string): Promise<void> {
  let resetDuringQuery = false;
  const unsubscribe = window.electronAPI.on.sessionReset(() => {
    resetDuringQuery = true;
  });
  try {
    const history = await sessionService.getShotHistory({ sessionId });
    if (!resetDuringQuery) useSessionStore.getState().applyShotHistory(sessionId, history);
  } catch {
    // Shot history refresh failure — non-critical, will retry on next event
  } finally {
    unsubscribe();
  }
}

/**
 * Loads the shot history of each session that becomes current and reloads it when a shot of the session is
 * nullified, so the history shows the nullified extra.
 */
export function useShotHistoryEvents(): void {
  const currentSessionId = useSessionStore((state) => state.currentSessionId);

  useEffect(() => {
    if (currentSessionId) void refreshShotHistory(currentSessionId);
  }, [currentSessionId]);

  useEffect(
    () =>
      window.electronAPI.on.positionExtraNullified((event) => {
        if (event.sessionId === useSessionStore.getState().currentSessionId) void refreshShotHistory(event.sessionId);
      }),
    [],
  );
}
