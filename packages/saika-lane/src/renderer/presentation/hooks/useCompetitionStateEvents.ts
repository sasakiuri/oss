// SPDX-License-Identifier: MIT
import { useEffect } from 'react';

import { applyCompetitionState, invalidateCompetitionStateReads } from '../stores/competitionSnapshot';

/** Applies every competition state main announces; startup restores the first one (useAppNavigation). */
export function useCompetitionStateEvents(): void {
  useEffect(() => {
    const unsubscribe = window.electronAPI.on.competitionStateChanged(applyCompetitionState);
    return () => {
      unsubscribe();
      invalidateCompetitionStateReads();
    };
  }, []);
}
