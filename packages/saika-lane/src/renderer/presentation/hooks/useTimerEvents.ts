// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';

import { useCompetitionStore } from '../stores/competitionStore';

/**
 * Subscription to the competition clock, which runs apart from the competition state
 *
 * - timerTick: Timer remaining time update
 * - timerExpired: The clock ran out
 */
export function useTimerEvents(): void {
  const updateTimer = useCompetitionStore((s) => s.updateTimer);
  const setTimerExpired = useCompetitionStore((s) => s.setTimerExpired);

  useEffect(() => {
    const unsubTimerTick = window.electronAPI.on.timerTick((data) => {
      updateTimer(data.remainingSeconds, data.totalSeconds);
    });
    return () => unsubTimerTick();
  }, [updateTimer]);

  useEffect(() => {
    const unsubTimerExpired = window.electronAPI.on.timerExpired(() => {
      setTimerExpired(true);
    });
    return () => unsubTimerExpired();
  }, [setTimerExpired]);
}
