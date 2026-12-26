import { useNavigationStore } from '@/renderer/presentation/stores/ui/navigation.store';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';

/** The open championship, the selected event and that event's participants and firing-point assignments. */
export function useChampionshipSelection() {
  const selectedChampionship = useChampionshipStore((s) => s.selectedChampionship);
  const selectedEventId = useChampionshipStore((s) => s.selectedEventId);
  const participants = useChampionshipStore((s) => s.participants);
  const firingPointAssignments = useChampionshipStore((s) => s.firingPointAssignments);
  const resultsEventId = useNavigationStore((state) => state.resultsEventId);
  const selectedEvent = selectedChampionship?.events.find((event) => event.id === selectedEventId);
  // A shortcut must still refer to the selected event in the loaded championship.
  const openResults = resultsEventId !== null && resultsEventId === selectedEvent?.id;
  return { selectedChampionship, selectedEventId, selectedEvent, participants, firingPointAssignments, openResults };
}
