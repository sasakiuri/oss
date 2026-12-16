// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useMemo, useState } from 'react';

import { useChampionshipActions } from '@/renderer/presentation/hooks/useChampionshipActions';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';

export type { ChampionshipResultContext } from '@/renderer/presentation/stores/domain/competitionControl.store';

/**
 * The championship, event and relay whose saved assignments the competition control applies. The championships are
 * read when the panel opens; choosing a championship or an event reads its details or its entries, reports a failed
 * read as an error notification and disables the choices meanwhile. The relay falls back to the event's first relay.
 */
export function useChampionshipAssignment() {
  const championships = useChampionshipStore((state) => state.championships);
  const selectedChampionship = useChampionshipStore((state) => state.selectedChampionship);
  const selectedEventId = useChampionshipStore((state) => state.selectedEventId);
  const participants = useChampionshipStore((state) => state.participants);
  const firingPointAssignments = useChampionshipStore((state) => state.firingPointAssignments);
  const addNotification = useNotificationStore((state) => state.addNotification);
  const {
    loadChampionships,
    loadChampionshipDetail,
    loadParticipants,
    loadFiringPointAssignments,
    setSelectedChampionship,
    setSelectedEventId,
    setParticipants,
    setFiringPointAssignments,
  } = useChampionshipActions();

  const [selectedChampionshipId, setSelectedChampionshipId] = useState(
    () => useChampionshipStore.getState().selectedChampionship?.id ?? '',
  );
  const [selectedRelay, setSelectedRelay] = useState<number | null>(null);
  const [loadingSelection, setLoadingSelection] = useState(false);

  useEffect(() => {
    void loadChampionships();
  }, [loadChampionships]);

  const selectedEvent = useMemo(
    () => selectedChampionship?.events.find((event) => event.id === selectedEventId) ?? null,
    [selectedChampionship, selectedEventId],
  );
  const relayNumbers = useMemo(
    () => [...new Set(firingPointAssignments.map((assignment) => assignment.relayNumber))].sort((a, b) => a - b),
    [firingPointAssignments],
  );

  useEffect(() => {
    setSelectedRelay((current) =>
      current !== null && relayNumbers.includes(current) ? current : (relayNumbers[0] ?? null),
    );
  }, [relayNumbers]);

  const handleChampionshipChange = useCallback(
    async (championshipId: string) => {
      setSelectedChampionshipId(championshipId);
      setSelectedRelay(null);
      setSelectedChampionship(null);
      if (!championshipId) return;

      setLoadingSelection(true);
      try {
        const response = await loadChampionshipDetail(championshipId);
        if (!response.success) addNotification('error', response.error.message);
        else if (response.data === null) addNotification('error', 'The selected championship was not found');
      } finally {
        setLoadingSelection(false);
      }
    },
    [addNotification, loadChampionshipDetail, setSelectedChampionship],
  );

  const handleEventChange = useCallback(
    async (eventId: string) => {
      setSelectedEventId(eventId || null);
      setSelectedRelay(null);
      setParticipants([]);
      setFiringPointAssignments([]);
      if (!eventId) return;

      setLoadingSelection(true);
      try {
        const [participantResponse, assignmentResponse] = await Promise.all([
          loadParticipants(eventId),
          loadFiringPointAssignments(eventId),
        ]);
        if (!participantResponse.success) addNotification('error', participantResponse.error.message);
        if (!assignmentResponse.success) addNotification('error', assignmentResponse.error.message);
      } finally {
        setLoadingSelection(false);
      }
    },
    [
      addNotification,
      loadFiringPointAssignments,
      loadParticipants,
      setFiringPointAssignments,
      setParticipants,
      setSelectedEventId,
    ],
  );

  return {
    championships,
    selectedChampionship,
    selectedChampionshipId,
    selectedEventId,
    selectedEvent,
    participants,
    firingPointAssignments,
    relayNumbers,
    selectedRelay,
    loadingSelection,
    chooseChampionship: handleChampionshipChange,
    chooseEvent: handleEventChange,
    chooseRelay: setSelectedRelay,
  };
}
