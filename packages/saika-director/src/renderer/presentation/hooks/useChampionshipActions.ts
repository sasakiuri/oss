import { useCallback, useEffect, useRef } from 'react';
import { useChampionshipStore, type ChampionshipReadSlice } from '../stores/domain/championship.store';
import { championshipService } from '@/renderer/services';
import type { SaveParticipantsPayload, SaveFiringPointAssignmentsPayload } from '@/shared/ipc/contracts';

/** Starts a request of `slice` in the store; `isCurrent` holds while no later request of the slice started. */
function startRequest(slice: ChampionshipReadSlice) {
  const request = useChampionshipStore.getState().startRequest(slice);
  return { isCurrent: () => useChampionshipStore.getState().requests[slice] === request };
}

/**
 * The championship selection and the reads and saves that fill the shared championship store, for the championship
 * screen and the competition control's assignment panel. Every instance shares the store's request numbers, so a
 * selection or a newer request from any screen makes an older reply stale; a reply that arrives after its own instance
 * unmounted is dropped as well. Championship and event commands belong to the championship screen.
 */
export function useChampionshipActions() {
  const setSelectedChampionshipInStore = useChampionshipStore((state) => state.setSelectedChampionship);
  const setSelectedEventId = useChampionshipStore((state) => state.setSelectedEventId);
  const setParticipants = useChampionshipStore((state) => state.setParticipants);
  const setFiringPointAssignments = useChampionshipStore((state) => state.setFiringPointAssignments);
  const resetStore = useChampionshipStore((state) => state.reset);
  const mounted = useRef(true);

  const setSelectedChampionship = useCallback(
    (championship: Parameters<typeof setSelectedChampionshipInStore>[0]) => {
      startRequest('detail');
      setSelectedChampionshipInStore(championship);
    },
    [setSelectedChampionshipInStore],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadChampionships = useCallback(async () => {
    const request = startRequest('list');
    const response = await championshipService.getAll();
    if (response.success && mounted.current && request.isCurrent()) {
      useChampionshipStore.getState().setChampionships(response.data.championships);
    }
    return response;
  }, []);

  const loadChampionshipDetail = useCallback(async (id: string) => {
    const request = startRequest('detail');
    const response = await championshipService.getDetail({ id });
    if (response.success && mounted.current && request.isCurrent()) {
      useChampionshipStore.getState().setSelectedChampionship(response.data);
    }
    return response;
  }, []);

  const loadParticipants = useCallback(async (eventId: string) => {
    const request = startRequest('participants');
    const response = await championshipService.getParticipants({ eventId });
    if (
      response.success &&
      mounted.current &&
      request.isCurrent() &&
      useChampionshipStore.getState().selectedEventId === eventId
    ) {
      useChampionshipStore.getState().setParticipants(response.data.participants);
    }
    return response;
  }, []);

  const loadFiringPointAssignments = useCallback(async (eventId: string) => {
    const request = startRequest('firingPointAssignments');
    const response = await championshipService.getFiringPointAssignments({ eventId });
    if (
      response.success &&
      mounted.current &&
      request.isCurrent() &&
      useChampionshipStore.getState().selectedEventId === eventId
    ) {
      useChampionshipStore.getState().setFiringPointAssignments(response.data.assignments);
    }
    return response;
  }, []);

  const saveParticipants = useCallback(async (payload: SaveParticipantsPayload) => {
    const request = startRequest('participants');
    const result = await championshipService.saveParticipants(payload);
    if (
      result.success &&
      mounted.current &&
      request.isCurrent() &&
      useChampionshipStore.getState().selectedEventId === payload.eventId
    ) {
      useChampionshipStore.getState().setParticipants(result.data.participants);
    }
    return result;
  }, []);

  const saveFiringPointAssignments = useCallback(async (payload: SaveFiringPointAssignmentsPayload) => {
    const request = startRequest('firingPointAssignments');
    const result = await championshipService.saveFiringPointAssignments(payload);
    if (
      result.success &&
      mounted.current &&
      request.isCurrent() &&
      useChampionshipStore.getState().selectedEventId === payload.eventId
    ) {
      useChampionshipStore.getState().setFiringPointAssignments(result.data.assignments);
    }
    return result;
  }, []);

  return {
    // Store actions
    setSelectedChampionship,
    setSelectedEventId,
    setParticipants,
    setFiringPointAssignments,
    reset: resetStore,
    // IPC actions
    loadChampionships,
    loadChampionshipDetail,
    loadParticipants,
    loadFiringPointAssignments,
    saveParticipants,
    saveFiringPointAssignments,
  };
}
