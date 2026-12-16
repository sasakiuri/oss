import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { estComplaintsService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { EstComplaintObservationDto } from '@/shared/ipc/contracts';

const noObservations: readonly EstComplaintObservationDto[] = [];

/**
 * Owns the Lane EST complaint observations of one competition and the command that opens a Target Examination case
 * from one. A change of the observed signals requests the list again and keeps it meanwhile. One error covers the
 * query and the command; each clears it when it starts.
 */
export function useEstComplaintInbox(
  competitionId: string,
  observedSignalIds: readonly string[],
  relayNumber: number | undefined,
) {
  const [openingSignalId, setOpeningSignalId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const observations = useScopedQuery(competitionId, {
    fetch: async () => unwrap(await estComplaintsService.listByCompetition({ competitionId })),
    setError,
    failure: 'Failed to load Lane EST complaints',
    refreshSignal: [...observedSignalIds].sort().join(':'),
  });

  /**
   * Opens a case from the signal for the named official and shows the observation it returns; `onOpened` then gets
   * the case. Does nothing without an official.
   */
  const openCase = async (signalId: string, openedBy: string, onOpened?: (caseId: string) => void) => {
    const official = openedBy.trim();
    if (!official) return;
    setOpeningSignalId(signalId);
    setError(null);
    try {
      const response = await estComplaintsService.openTargetExamination({
        signalId,
        openedBy: official,
        ...(relayNumber ? { relayNumber } : {}),
      });
      const opened = unwrap(response);
      observations.set(
        (current) =>
          current?.map((observation) => (observation.signalId === signalId ? opened.observation : observation)) ?? null,
      );
      onOpened?.(opened.targetExaminationCaseId);
    } catch (caught) {
      setError(errorMessage(caught, 'Failed to open the target examination'));
    } finally {
      setOpeningSignalId(null);
    }
  };

  return {
    observations: observations.data ?? noObservations,
    loading: observations.loading,
    openingSignalId,
    error,
    load: observations.reload,
    openCase,
  };
}
