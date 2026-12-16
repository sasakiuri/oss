import { useCallback, useEffect, useRef } from 'react';
import { useChampionshipStore, type ChampionshipReadSlice } from '../stores/domain/championship.store';
import { useNotificationStore } from '../stores/ui/notifications.store';
import { championshipService } from '@/renderer/services';
import { errorMessage, type DataResponse } from '@/renderer/services/serviceError';
import type {
  CreateChampionshipPayload,
  UpdateChampionshipPayload,
  CreateEventPayload,
  UpdateEventPayload,
  SaveParticipantsPayload,
  SaveFiringPointAssignmentsPayload,
} from '@/shared/ipc/contracts';

/** A reload after a successful command never turns it into a failure; a failed reload is reported on its own. */
async function refreshAfterCommand(refresh: () => Promise<DataResponse<unknown>>, failure: string): Promise<void> {
  let message: string | null;
  try {
    const response = await refresh();
    message = response.success ? null : response.error.message;
  } catch (error) {
    message = errorMessage(error);
  }
  if (message !== null) useNotificationStore.getState().addNotification('error', `${failure}: ${message}`);
}

/** Starts a request of `slice` in the store; `isCurrent` holds while no later request of the slice started. */
function startRequest(slice: ChampionshipReadSlice) {
  const request = useChampionshipStore.getState().startRequest(slice);
  return { isCurrent: () => useChampionshipStore.getState().requests[slice] === request };
}

/**
 * Championship reads and commands over the shared championship store. Every instance shares the store's request
 * numbers, so a selection or a newer read from any screen makes an older reply stale; a reply that arrives after its
 * own instance unmounted is dropped as well.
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
    const response = await championshipService.getAll();
    if (response.success) {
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

  const createChampionship = useCallback(
    async (payload: CreateChampionshipPayload) => {
      const result = await championshipService.create(payload);
      if (result.success) {
        await refreshAfterCommand(loadChampionships, 'The championship was created, but refreshing the list failed');
      }
      return result;
    },
    [loadChampionships],
  );

  const updateChampionship = useCallback(
    async (payload: UpdateChampionshipPayload) => {
      const result = await championshipService.update(payload);
      if (result.success) {
        const failure = 'The championship was updated, but refreshing it failed';
        await refreshAfterCommand(loadChampionships, failure);
        if (useChampionshipStore.getState().selectedChampionship?.id === payload.id) {
          await refreshAfterCommand(() => loadChampionshipDetail(payload.id), failure);
        }
      }
      return result;
    },
    [loadChampionships, loadChampionshipDetail],
  );

  const deleteChampionship = useCallback(
    async (id: string) => {
      const result = await championshipService.delete({ id });
      if (result.success) {
        await refreshAfterCommand(loadChampionships, 'The championship was deleted, but refreshing the list failed');
        if (useChampionshipStore.getState().selectedChampionship?.id === id) {
          setSelectedChampionship(null);
        }
      }
      return result;
    },
    [loadChampionships, setSelectedChampionship],
  );

  const createEvent = useCallback(
    async (payload: CreateEventPayload) => {
      const result = await championshipService.createEvent(payload);
      if (result.success) {
        await refreshAfterCommand(
          () => loadChampionshipDetail(payload.championshipId),
          'The event was added, but refreshing the championship failed',
        );
      }
      return result;
    },
    [loadChampionshipDetail],
  );

  const deleteEvent = useCallback(
    async (id: string) => {
      const result = await championshipService.deleteEvent({ id });
      if (result.success) {
        const currentChampionship = useChampionshipStore.getState().selectedChampionship;
        if (currentChampionship) {
          await refreshAfterCommand(
            () => loadChampionshipDetail(currentChampionship.id),
            'The event was deleted, but refreshing the championship failed',
          );
        }
      }
      return result;
    },
    [loadChampionshipDetail],
  );

  const updateEvent = useCallback(
    async (payload: UpdateEventPayload) => {
      const result = await championshipService.updateEvent(payload);
      if (result.success) {
        const currentId = useChampionshipStore.getState().selectedChampionship?.id;
        if (currentId) {
          await refreshAfterCommand(
            () => loadChampionshipDetail(currentId),
            'The event was updated, but refreshing the championship failed',
          );
        }
      }
      return result;
    },
    [loadChampionshipDetail],
  );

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
    createChampionship,
    updateChampionship,
    deleteChampionship,
    createEvent,
    updateEvent,
    deleteEvent,
    saveParticipants,
    saveFiringPointAssignments,
  };
}
