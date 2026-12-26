// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { competitionService } from '@/renderer/services/competitionService';
import { errorMessage } from '@/shared/errors/errorMessage';

/**
 * Finishing the saved run after confirmation. A failure stays visible while a retry runs, until a newer failure
 * replaces it.
 */
export function useFinishSavedRun(competitionId: string, onFinished: () => Promise<void>) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finish = async () => {
    setConfirming(false);
    setBusy(true);
    try {
      await competitionService.finishCompetition({ competitionId });
      await onFinished();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return { confirming, setConfirming, busy, error, finish };
}
