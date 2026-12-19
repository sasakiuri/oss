import { useCallback, useEffect, useRef } from 'react';
import { useChampionshipStore, type ChampionshipReadSlice } from '../stores/domain/championship.store';
import { championshipService } from '@/renderer/services';
import type { SaveParticipantsPayload, SaveFiringPointAssignmentsPayload } from '@/shared/ipc/contracts';

type RequestArgs =
  [slice: 'list' | 'detail'] | [slice: Exclude<ChampionshipReadSlice, 'list' | 'detail'>, eventId: string];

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
  const isMounted = useCallback(() => mounted.current, []);

  const startRequest = useCallback((...[slice, eventId]: RequestArgs) => {
    const request = useChampionshipStore.getState().startRequest(slice);
    return () => {
      const state = useChampionshipStore.getState();
      return (
        mounted.current &&
        state.requests[slice] === request &&
        (eventId === undefined || state.selectedEventId === eventId)
      );
    };
  }, []);

  const setSelectedChampionship = useCallback(
    (championship: Parameters<typeof setSelectedChampionshipInStore>[0]) => {
      startRequest('detail');
      setSelectedChampionshipInStore(championship);
    },
    [setSelectedChampionshipInStore, startRequest],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadChampionships = useCallback(async () => {
    const isCurrent = startRequest('list');
    const response = await championshipService.getAll();
    if (response.success && isCurrent()) {
      useChampionshipStore.getState().setChampionships(response.data.championships);
    }
    return response;
  }, [startRequest]);

  const loadChampionshipDetail = useCallback(
    async (id: string) => {
      const isCurrent = startRequest('detail');
      const response = await championshipService.getDetail({ id });
      if (response.success && isCurrent()) {
        useChampionshipStore.getState().setSelectedChampionship(response.data);
      }
      return response;
    },
    [startRequest],
  );

  const loadParticipants = useCallback(
    async (eventId: string) => {
      const isCurrent = startRequest('participants', eventId);
      const response = await championshipService.getParticipants({ eventId });
      if (response.success && isCurrent()) {
        useChampionshipStore.getState().setParticipants(response.data.participants);
      }
      return response;
    },
    [startRequest],
  );

  const loadFiringPointAssignments = useCallback(
    async (eventId: string) => {
      const isCurrent = startRequest('firingPointAssignments', eventId);
      const response = await championshipService.getFiringPointAssignments({ eventId });
      if (response.success && isCurrent()) {
        useChampionshipStore.getState().setFiringPointAssignments(response.data.assignments);
      }
      return response;
    },
    [startRequest],
  );

  const loadEventRoster = useCallback(
    (eventId: string) => Promise.all([loadParticipants(eventId), loadFiringPointAssignments(eventId)]),
    [loadParticipants, loadFiringPointAssignments],
  );

  const saveParticipants = useCallback(
    async (payload: SaveParticipantsPayload) => {
      const isCurrent = startRequest('participants', payload.eventId);
      const result = await championshipService.saveParticipants(payload);
      if (result.success && isCurrent()) {
        useChampionshipStore.getState().setParticipants(result.data.participants);
      }
      return result;
    },
    [startRequest],
  );

  const saveFiringPointAssignments = useCallback(
    async (payload: SaveFiringPointAssignmentsPayload) => {
      const isCurrent = startRequest('firingPointAssignments', payload.eventId);
      const result = await championshipService.saveFiringPointAssignments(payload);
      if (result.success && isCurrent()) {
        useChampionshipStore.getState().setFiringPointAssignments(result.data.assignments);
      }
      return result;
    },
    [startRequest],
  );

  return {
    isMounted,
    // Store actions
    setSelectedChampionship,
    setSelectedEventId,
    setParticipants,
    setFiringPointAssignments,
    reset: resetStore,
    // IPC actions
    loadEventRoster,
    loadChampionships,
    loadChampionshipDetail,
    loadParticipants,
    loadFiringPointAssignments,
    saveParticipants,
    saveFiringPointAssignments,
  };
}
