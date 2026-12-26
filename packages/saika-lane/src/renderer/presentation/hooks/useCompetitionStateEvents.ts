// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';

import {
  applyCompetitionStateFailure,
  applyCompetitionState,
  invalidateCompetitionStateReads,
} from '../stores/competitionSnapshot';

/** Applies every competition state main announces; startup restores the first one (useAppNavigation). */
export function useCompetitionStateEvents(): void {
  useEffect(() => {
    const unsubscribe = window.electronAPI.on.competitionStateChanged(applyCompetitionState);
    const stopFailures = window.electronAPI.on.competitionStateUnavailable(applyCompetitionStateFailure);
    return () => {
      stopFailures();
      unsubscribe();
      invalidateCompetitionStateReads();
    };
  }, []);
}
