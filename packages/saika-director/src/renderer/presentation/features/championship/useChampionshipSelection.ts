import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';

/** The open championship, the selected event and that event's participants and firing-point assignments. */
export function useChampionshipSelection() {
  const selectedChampionship = useChampionshipStore((s) => s.selectedChampionship);
  const selectedEventId = useChampionshipStore((s) => s.selectedEventId);
  const participants = useChampionshipStore((s) => s.participants);
  const firingPointAssignments = useChampionshipStore((s) => s.firingPointAssignments);
  return { selectedChampionship, selectedEventId, participants, firingPointAssignments };
}
