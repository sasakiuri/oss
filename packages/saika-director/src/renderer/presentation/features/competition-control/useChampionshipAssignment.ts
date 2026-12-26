// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useChampionshipActions } from '@/renderer/presentation/hooks/useChampionshipActions';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { errorMessage } from '@/renderer/services/serviceError';

import type { PendingRelay } from '@/renderer/presentation/stores/domain/competitionControl.store';

export type {
  ChampionshipResultContext,
  PendingRelay,
} from '@/renderer/presentation/stores/domain/competitionControl.store';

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
    loadEventRoster,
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
  const mounted = useRef(true);
  const selectionRequest = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      selectionRequest.current += 1;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.resolve(loadChampionships()).catch((caught) => {
      if (active) addNotification('error', errorMessage(caught, 'Failed to load championships'));
    });
    return () => {
      active = false;
    };
  }, [addNotification, loadChampionships]);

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
      const request = ++selectionRequest.current;
      setSelectedChampionshipId(championshipId);
      setSelectedRelay(null);
      setSelectedChampionship(null);
      if (!championshipId) {
        setLoadingSelection(false);
        return;
      }

      setLoadingSelection(true);
      try {
        const response = await loadChampionshipDetail(championshipId);
        if (!mounted.current || selectionRequest.current !== request) return;
        if (!response.success) addNotification('error', response.error.message);
        else if (response.data === null) addNotification('error', 'The selected championship was not found');
      } catch (caught) {
        if (!mounted.current || selectionRequest.current !== request) return;
        addNotification('error', errorMessage(caught, 'Failed to load championship details'));
      } finally {
        if (mounted.current && selectionRequest.current === request) setLoadingSelection(false);
      }
    },
    [addNotification, loadChampionshipDetail, setSelectedChampionship],
  );

  const handleEventChange = useCallback(
    async (eventId: string) => {
      const request = ++selectionRequest.current;
      setSelectedEventId(eventId || null);
      setSelectedRelay(null);
      setParticipants([]);
      setFiringPointAssignments([]);
      if (!eventId) {
        setLoadingSelection(false);
        return;
      }

      setLoadingSelection(true);
      try {
        const [participantResponse, assignmentResponse] = await loadEventRoster(eventId);
        if (!mounted.current || selectionRequest.current !== request) return;
        if (!participantResponse.success) addNotification('error', participantResponse.error.message);
        if (!assignmentResponse.success) addNotification('error', assignmentResponse.error.message);
      } catch (caught) {
        if (!mounted.current || selectionRequest.current !== request) return;
        addNotification('error', errorMessage(caught, 'Failed to load event roster'));
      } finally {
        if (mounted.current && selectionRequest.current === request) setLoadingSelection(false);
      }
    },
    [addNotification, loadEventRoster, setFiringPointAssignments, setParticipants, setSelectedEventId],
  );

  const restoreRelay = async (pending: PendingRelay) => {
    const next = selectionRequest.current + 1;
    await handleChampionshipChange(pending.championshipId);
    if (!mounted.current || selectionRequest.current !== next) return;
    const detail = useChampionshipStore.getState().selectedChampionship;
    if (detail?.id !== pending.championshipId || !detail.events.some(({ id }) => id === pending.eventId)) {
      addNotification('error', 'The original event could not be loaded.');
      return;
    }
    await handleEventChange(pending.eventId);
    if (mounted.current && selectionRequest.current === next + 1) setSelectedRelay(pending.relayNumber);
  };

  return {
    restoreRelay,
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
