// SPDX-License-Identifier: Apache-2.0
/** Restores the main-owned run before leaving the minimum two-second splash. */
import { useCallback, useEffect, useState } from 'react';

import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { competitionService } from '@/renderer/services/competitionService';
import { sessionService } from '@/renderer/services/sessionService';
import { startupService } from '@/renderer/services/startupService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { StartupStateDto } from '@/shared/ipc/contracts';

/** The screen to show; the recovery screen carries the startup state that needs attention. */
export type AppScreen = { screen: 'splash' } | { screen: 'main' } | { screen: 'recovery'; startup: StartupStateDto };

export function useAppNavigation() {
  const [view, setView] = useState<AppScreen>({ screen: 'splash' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(async () => {
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let dirty = false;
    const markDirty = () => {
      dirty = true;
    };
    // Subscribe before any invoke, including readiness: live transitions may race the replies.
    const on = window.electronAPI.on;
    const unsubscribe = [
      on.competitionStateChanged,
      on.competitionStateUnavailable,
      on.timerExpired,
      on.sessionStarted,
      on.modeSwitched,
      on.sessionReset,
      on.shotRecorded,
      on.shotHistoryRevised,
      on.positionExtraNullified,
    ].map((subscribe) => subscribe(markDirty));
    const stopWatching = () => {
      for (const stop of unsubscribe.splice(0)) stop();
    };
    let splashTimer: ReturnType<typeof setTimeout>;
    const minimum = new Promise<void>((resolve) => {
      splashTimer = setTimeout(resolve, attempt === 0 ? 2000 : 0);
    });
    const hydrate = async (state: StartupStateDto) => {
      if (state.status !== 'READY' || !state.competitionId || !state.sessionId) return;
      const [competition, history] = await Promise.all([
        competitionService.getCompetitionState({ competitionId: state.competitionId }),
        sessionService.getShotHistory({ sessionId: state.sessionId }),
      ]);
      if (cancelled || dirty) return;
      useSessionStore.getState().restore({
        sessionId: state.sessionId,
        discipline: history.discipline,
        mode: competition.effectiveMode,
        shots: history.shots,
        nullifiedExtras: history.nullifiedExtras,
        currentSeriesStartIndex: state.currentSeriesStartIndex,
      });
      useCompetitionStore.getState().restore(competition);
    };
    void (async () => {
      let state: StartupStateDto;
      let retryRequested = attempt !== 0;
      // A notification can invalidate any read, including a retry or a failed history query.
      do {
        dirty = false;
        try {
          state = await (retryRequested ? startupService.retryStartup() : startupService.getStartupState());
          if (cancelled) return;
          await hydrate(state);
        } catch (error) {
          state = {
            status: 'ERROR',
            error: errorMessage(error),
            competitionId: null,
            sessionId: null,
            currentSeriesStartIndex: 0,
            canFinish: false,
          };
        }
        retryRequested = false;
      } while (dirty && !cancelled);
      stopWatching();
      await minimum;
      if (!cancelled) {
        setView(state.status === 'READY' ? { screen: 'main' } : { screen: 'recovery', startup: state });
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(splashTimer);
      stopWatching();
    };
  }, [attempt]);

  return { ...view, retry };
}
