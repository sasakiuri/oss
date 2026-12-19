// SPDX-License-Identifier: MIT
import { useEffect } from 'react';

import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { sessionService } from '@/renderer/services/sessionService';

/** Own the lifetime of every history query, including resets that keep the session ID. */
export function useSessionEvents(): void {
  useEffect(() => {
    let generation = 0;
    const revised = new Set<string>();
    const { getState } = useSessionStore;
    async function refresh(sessionId: string) {
      const started = generation;
      try {
        const history = await sessionService.getShotHistory({ sessionId });
        if (generation !== started) return;
        getState().applyShotHistory(sessionId, history, revised);
        revised.clear();
      } catch {
        // A subsequent event can retry the history query. Live shots remain available.
      }
    }

    const on = window.electronAPI.on;
    const unsubscribe = [
      on.sessionStarted((event) => {
        generation++;
        revised.clear();
        const session = getState();
        session.resetSession();
        session.setSessionId(event.sessionId);
        if (event.discipline) session.setDiscipline(event.discipline);
        void refresh(event.sessionId);
      }),
      on.modeSwitched((event) => getState().setMode(event.mode)),
      on.sessionReset(() => {
        generation++;
        revised.clear();
        getState().clearSessionData();
      }),
      on.shotHistoryRevised((event) => {
        if (event.sessionId !== getState().currentSessionId) return;
        // Older reads can still contain the annulled originals. Keep revisions until the read succeeds.
        generation++;
        for (const id of event.shotIds) revised.add(id);
        void refresh(event.sessionId);
      }),
      on.positionExtraNullified((event) => {
        if (event.sessionId === getState().currentSessionId) void refresh(event.sessionId);
      }),
    ];
    // Startup restores ID and history together. A session already present on mount still needs a read.
    const current = getState().currentSessionId;
    if (current) void refresh(current);
    return () => {
      generation++;
      revised.clear();
      unsubscribe.forEach((stop) => stop());
    };
  }, []);
}
