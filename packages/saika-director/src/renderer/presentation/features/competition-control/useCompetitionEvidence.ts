// SPDX-License-Identifier: MIT
import { useEvent } from '@/renderer/presentation/hooks/useEvent';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { mqttService } from '@/renderer/services';
import { unwrap, type DataResponse } from '@/renderer/services/serviceError';
import type { FiringWindowViolationDto, ShotObservationEvidenceDto } from '@/shared/ipc/contracts';

const none: never[] = [];

/**
 * One competition's list: read once per visit of the competition, and extended by live events. A live event outdates
 * the read in flight, so its older response cannot erase the event; an item already listed is not added again. A failed
 * read lists nothing. Without a competition nothing is read.
 */
function useLiveCompetitionList<T>(
  competitionId: string | null,
  read: (competitionId: string) => Promise<DataResponse<T[]>>,
  idOf: (item: T) => string,
) {
  const query = useScopedQuery<T[]>(competitionId ?? '', {
    fetch: async () => (competitionId ? unwrap(await read(competitionId)) : []),
    setError: () => undefined,
  });
  const add = (item: T) => {
    query.visit.invalidate();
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
