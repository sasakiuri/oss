// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';

import { startCompetitionType } from '@/renderer/presentation/stores/competitionTypeChoice';
import { competitionService } from '@/renderer/services/competitionService';
import { startupService } from '@/renderer/services/startupService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { CompetitionTypeDto, StartupStateDto } from '@/shared/ipc/contracts';

/**
 * The recovery actions for a saved run: setting it aside after confirmation, and creating a competition of a
 * chosen type, whose list is read while the state allows choosing one; each loaded list selects its first type.
 * One error shows the newest failure of the list, set-aside or create; it stays visible while a retry runs.
 */
export function useStartupRecovery(state: StartupStateDto, onRetry: () => Promise<void>) {
  const [setAsideConfirmation, setSetAsideConfirmation] = useState(false);
  const [types, setTypes] = useState<CompetitionTypeDto[]>([]);
  const [typeId, setTypeId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!state.canChooseType) return;
    let cancelled = false;
    void competitionService
      .getCompetitionTypes()
      .then((available) => {
        if (!cancelled) {
          setTypes(available);
          setTypeId(available[0]?.id ?? '');
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [state.canChooseType]);
  const setAside = async () => {
    setSetAsideConfirmation(false);
    setBusy(true);
    try {
      await startupService.setAsideSavedRun();
      await onRetry();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const create = async () => {
    setBusy(true);
    try {
      await startCompetitionType(typeId, { startStage: false, requireSaved: true });
      await onRetry();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return { setAsideConfirmation, setSetAsideConfirmation, types, typeId, setTypeId, busy, error, setAside, create };
}
