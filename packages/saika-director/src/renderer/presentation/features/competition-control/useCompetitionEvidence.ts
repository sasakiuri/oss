// SPDX-License-Identifier: Apache-2.0
import { useEvent } from '@/renderer/presentation/hooks/useEvent';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { mqttService } from '@/renderer/services';
import { unwrap, type DataResponse } from '@/renderer/services/serviceError';
import type { FiringWindowViolationDto, ShotObservationEvidenceDto } from '@/shared/ipc/contracts';

const none: never[] = [];

/**
 * Read history once per visit. Notifications can arrive before the read completes. Keep those
 * items in arrival order after the older history and prefer their values over a stale snapshot.
 */
function useLiveCompetitionList<T>(
  competitionId: string | null,
  read: (competitionId: string) => Promise<DataResponse<T[]>>,
  idOf: (item: T) => string,
) {
  const query = useScopedQuery<T[]>(competitionId ?? '', {
    fetch: async () => (competitionId ? unwrap(await read(competitionId)) : []),
    setError: () => undefined,
    mergeResponse: (live, history) => {
      if (!live?.length) return history;
      const received = new Set(live.map(idOf));
      return [...history.filter((item) => !received.has(idOf(item))), ...live];
    },
  });
  const add = (item: T) => {
    query.set((current) => {
      const listed = current ?? none;
      return listed.some((entry) => idOf(entry) === idOf(item)) ? listed : [...listed, item];
    });
  };
  return { items: query.data ?? none, add };
}

/** The firing-window violations and shot observation evidence of the selected competition. */
export function useCompetitionEvidence(selectedCompetitionId: string | null) {
  const violations = useLiveCompetitionList<FiringWindowViolationDto>(
    selectedCompetitionId,
    (competitionId) => mqttService.getFiringWindowViolations({ competitionId }),
    (violation) => violation.id,
  );
  const observations = useLiveCompetitionList<ShotObservationEvidenceDto>(
    selectedCompetitionId,
    (competitionId) => mqttService.getShotObservationEvidence({ competitionId }),
    (evidence) => evidence.evidenceId,
  );
  useEvent('firingWindowViolationDetected', (violation) => {
    if (violation.competitionId === selectedCompetitionId) violations.add(violation);
  });
  useEvent('shotObservationEvidenceObserved', (evidence) => {
    if (evidence.competition?.competitionId === selectedCompetitionId) observations.add(evidence);
  });
  return { firingWindowViolations: violations.items, shotObservationEvidence: observations.items };
}
