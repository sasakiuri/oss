// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';

import { useFinalCueStore } from '@/renderer/presentation/stores/finalCueStore';
import { useSafetyStopStore } from '@/renderer/presentation/stores/safetyStopStore';

/** Director timestamps both the cue and the clearance, including after a retained cue is redelivered. */
function canDisplayCue(publishedAt: string): boolean {
  const { state } = useSafetyStopStore.getState();
  return state.status === 'CLEAR' && (!state.clearedAt || Date.parse(publishedAt) > Date.parse(state.clearedAt));
}

export function useFinalCueEvents(): void {
  const setCue = useFinalCueStore((state) => state.setCue);

  useEffect(() => {
    const unsubscribeSafety = useSafetyStopStore.subscribe(() => {
      // A STOP can arrive before or after the initial cue. Discard the interrupted
      // command here even if the STOP and its clearance render in a single batch.
      const { competitionId, cue } = useFinalCueStore.getState();
      if (competitionId && cue && !canDisplayCue(cue.publishedAt)) setCue(competitionId, null);
    });
    const unsubscribeCue = window.electronAPI.on.competitionCueChanged(({ competitionId, cue }) => {
      if (!cue || canDisplayCue(cue.publishedAt)) setCue(competitionId, cue);
    });
    return () => {
      unsubscribeCue();
      unsubscribeSafety();
    };
  }, [setCue]);
}
