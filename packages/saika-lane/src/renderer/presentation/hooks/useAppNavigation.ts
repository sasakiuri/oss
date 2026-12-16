// SPDX-License-Identifier: MIT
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
      on.competitionStarted,
      on.competitionFinished,
      on.phaseChanged,
      on.seriesCompleted,
      on.competitionInterruptionChanged,
      on.timerExpired,
      on.sessionStarted,
      on.modeSwitched,
      on.sessionReset,
      on.shotRecorded,
      on.positionExtraNullified,
    ].map((subscribe) => subscribe(markDirty));
    let splashTimer: ReturnType<typeof setTimeout>;
    const minimum = new Promise<void>((resolve) => {
      splashTimer = setTimeout(resolve, attempt === 0 ? 2000 : 0);
    });
    const hydrate = async (state: StartupStateDto, requery = false) => {
      if (state.status !== 'READY' || !state.competitionId || !state.sessionId) return;
      const [competition, history, score] = await Promise.all([
        competitionService.getCompetitionState({ competitionId: state.competitionId }),
        sessionService.getShotHistory({ sessionId: state.sessionId }),
        sessionService.getSessionScore({ sessionId: state.sessionId }),
      ]);
      if (cancelled || (dirty && !requery)) return;
      useSessionStore.getState().restore({
        sessionId: state.sessionId,
        discipline: score.discipline,
        mode:
          competition.athleteTargetControl?.effective ??
          (competition.interruption?.status === 'SIGHTING' ? 'SIGHTING' : competition.scored ? 'MATCH' : 'SIGHTING'),
        shots: history.shots,
        nullifiedExtras: history.nullifiedExtras,
        currentSeriesStartIndex: state.currentSeriesStartIndex,
      });
      useCompetitionStore.getState().applySnapshot(competition);
    };
    void (async () => {
      let state: StartupStateDto;
      try {
        state = await (attempt === 0 ? startupService.getStartupState() : startupService.retryStartup());
        await hydrate(state);
        if (dirty) {
          dirty = false;
          state = await startupService.getStartupState();
          await hydrate(state, true);
        }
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
      await minimum;
      if (!cancelled) {
        setView(state.status === 'READY' ? { screen: 'main' } : { screen: 'recovery', startup: state });
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(splashTimer);
      unsubscribe.forEach((stop) => stop());
    };
  }, [attempt]);

  return { ...view, retry };
}
