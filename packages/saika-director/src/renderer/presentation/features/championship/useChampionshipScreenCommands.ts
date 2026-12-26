import { useCallback, useRef, useState } from 'react';

import type { useChampionshipActions } from '@/renderer/presentation/hooks/useChampionshipActions';
import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { championshipService, operationalArchivesService } from '@/renderer/services';
import { errorMessage, unwrap, unwrapData, type DataResponse } from '@/renderer/services/serviceError';
import type { EventType } from '@/shared/constants/competition';
import type {
  ChampionshipDetailDto,
  ChampionshipDto,
  EventDto,
  ParticipantDto,
  SaveParticipantsPayload,
} from '@/shared/ipc/contracts';
import { sameAssignments, type AssignmentRow } from './assignmentGrid';

/** The reads, saves and selection of the shared championship store that the commands use. */
type ChampionshipScreenActions = Pick<
  ReturnType<typeof useChampionshipActions>,
  | 'isMounted'
  | 'loadChampionships'
  | 'loadChampionshipDetail'
  | 'loadEventRoster'
  | 'saveParticipants'
  | 'saveFiringPointAssignments'
  | 'setSelectedEventId'
>;

/** The screen's view changes that follow a successful command. They must be stable across renders. */
export interface ChampionshipScreenNavigation {
  readonly showList: () => void;
  readonly showDetail: () => void;
  /** Leaves the championship edit form for the details. */
  readonly closeChampionshipEdit: () => void;
  /** Hides the event form and keeps the event it was opened for. */
  readonly hideEventForm: () => void;
  /** Hides the event form and forgets the event it was opened for. */
  readonly closeEventForm: () => void;
}

interface ChampionshipScreenCommandsOptions {
  readonly actions: ChampionshipScreenActions;
  readonly selectedChampionship: ChampionshipDetailDto | null;
  readonly selectedEventId: string | null;
  readonly participants: readonly ParticipantDto[];
  /** The championship and the event whose edit forms are open. */
  readonly editTarget: ChampionshipDto | null;
  readonly editEventTarget: EventDto | null;
  readonly navigation: ChampionshipScreenNavigation;
}

type ChampionshipFields = { name: string; date: string; venue: string };
type EventFields = { name: string; eventType: EventType };

/**
 * Reads again after a successful command. A failed read never turns the command into a failure: it is reported on its
 * own as `failure: <message>`.
 */
export async function refreshAfterCommand(
  refresh: () => Promise<DataResponse<unknown>>,
  failure: string,
  notifyError: (message: string) => void,
): Promise<void> {
  let message: string | null;
  try {
    const response = await refresh();
    message = response.success ? null : response.error.message;
  } catch (error) {
    message = errorMessage(error);
  }
  if (message !== null) notifyError(`${failure}: ${message}`);
}

/**
 * A failed command's notification text: the message of an error or of a `{ message }` object, else `fallback`.
 * Unlike `errorMessage` from serviceError, a rejected value without a message never prints itself.
 */
function failureMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return fallback;
}

/**
 * The championship screen's championship and event commands: each calls the service, reads the changed list or
 * championship again, reports its failure as an error notification and changes the view only after it succeeded.
 */
export function useChampionshipScreenCommands({
  actions,
  selectedChampionship,
  selectedEventId,
  participants,
  editTarget,
  editEventTarget,
  navigation,
}: ChampionshipScreenCommandsOptions) {
  const addNotification = useNotificationStore((state) => state.addNotification);
  const [exportingEvidence, setExportingEvidence] = useState(false);
  const {
    isMounted,
    loadChampionships,
    loadChampionshipDetail,
    loadEventRoster,
    saveParticipants,
    saveFiringPointAssignments,
    setSelectedEventId,
  } = actions;
  const notifyError = useCallback((message: string) => addNotification('error', message), [addNotification]);
  const { showList, showDetail, closeChampionshipEdit, hideEventForm, closeEventForm } = navigation;

  const latestOpen = useRef(0);
  const openChampionship = useCallback(
    async (championship: ChampionshipDto) => {
      const request = ++latestOpen.current;
      try {
        const response = await loadChampionshipDetail(championship.id);
        if (request !== latestOpen.current) return;
        const detail = unwrap(response);
        if (detail === null) {
          addNotification('error', 'The selected championship was not found');
          return;
        }
        showDetail();
      } catch (error) {
        if (request === latestOpen.current)
          addNotification('error', failureMessage(error, 'Failed to load the championship'));
      }
    },
    [addNotification, loadChampionshipDetail, showDetail],
  );

  const submitNewChampionship = useCallback(
    async (data: ChampionshipFields) => {
      try {
        unwrap(await championshipService.create(data), 'Failed to create the championship');
        await refreshAfterCommand(
          loadChampionships,
          'The championship was created, but refreshing the list failed',
          notifyError,
        );
        showList();
      } catch (error) {
        addNotification('error', failureMessage(error, 'Failed to create the championship'));
      }
    },
    [addNotification, loadChampionships, notifyError, showList],
  );

  const submitChampionshipEdit = useCallback(
    async (data: ChampionshipFields) => {
      if (!editTarget) return;
      const { id } = editTarget;
      try {
        unwrap(await championshipService.update({ id, ...data }), 'Failed to update the championship');
        const failure = 'The championship was updated, but refreshing it failed';
        await refreshAfterCommand(loadChampionships, failure, notifyError);
        if (selectedChampionship?.id === id) {
          await refreshAfterCommand(() => loadChampionshipDetail(id), failure, notifyError);
        }
        closeChampionshipEdit();
      } catch (error) {
        addNotification('error', failureMessage(error, 'Failed to update the championship'));
      }
    },
    [
      addNotification,
      editTarget,
      loadChampionships,
      loadChampionshipDetail,
      notifyError,
      selectedChampionship,
      closeChampionshipEdit,
    ],
  );

  const loadEventEntries = useCallback(
    async (eventId: string) => {
      try {
        const [participantsLoaded, assignmentsLoaded] = await loadEventRoster(eventId);
        unwrap(participantsLoaded);
        unwrap(assignmentsLoaded);
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    [loadEventRoster],
  );

  const openEvent = useCallback(
    async (eventId: string) => {
      setSelectedEventId(eventId);
      const failure = await loadEventEntries(eventId);
      if (failure !== null) notifyError(failure);
    },
    [setSelectedEventId, loadEventEntries, notifyError],
  );

  const submitNewEvent = useCallback(
    async (data: EventFields) => {
      if (!selectedChampionship) return;
      const championshipId = selectedChampionship.id;
      let eventId: string;
      try {
        const created = await championshipService.createEvent({ championshipId, ...data });
        if (!isMounted()) return;
        if (created.success) {
          await refreshAfterCommand(
            () => loadChampionshipDetail(championshipId),
            'The event was added, but refreshing the championship failed',
            notifyError,
          );
        }
        if (!isMounted()) return;
        // A success without the new event's id fails like an unsuccessful response.
        eventId = unwrapData(created, 'Failed to add the event');
        hideEventForm();
        setSelectedEventId(eventId);
      } catch (error) {
        addNotification('error', failureMessage(error, 'Failed to add the event'));
        return;
      }
      // The event exists by now: a failed load of its entries is reported on its own.
      const loadFailure = await loadEventEntries(eventId);
      if (loadFailure !== null) {
        addNotification('error', `The event was added, but loading its entries failed: ${loadFailure}`);
      }
    },
    [
      addNotification,
      selectedChampionship,
      loadChampionshipDetail,
      notifyError,
      hideEventForm,
      isMounted,
      setSelectedEventId,
      loadEventEntries,
    ],
  );

  /** Reads the selected championship again after an event command, if one is selected. */
  const refreshCurrentChampionship = useCallback(
    async (failure: string) => {
      if (!selectedChampionship) return;
      const { id } = selectedChampionship;
      await refreshAfterCommand(() => loadChampionshipDetail(id), failure, notifyError);
    },
    [selectedChampionship, loadChampionshipDetail, notifyError],
  );

  const submitEventEdit = useCallback(
    async (data: EventFields) => {
      if (!editEventTarget) return;
      try {
        unwrap(
          await championshipService.updateEvent({ id: editEventTarget.id, ...data }),
          'Failed to update the event',
        );
        await refreshCurrentChampionship('The event was updated, but refreshing the championship failed');
        closeEventForm();
      } catch (error) {
        addNotification('error', failureMessage(error, 'Failed to update the event'));
      }
    },
    [addNotification, editEventTarget, refreshCurrentChampionship, closeEventForm],
  );

  const confirmAndDeleteEvent = useCallback(
    async (eventId: string) => {
      if (!(await useConfirmDialogStore.getState().openConfirm('Delete this event?'))) return;
      try {
        unwrap(await championshipService.deleteEvent({ id: eventId }), 'Failed to delete the event');
        await refreshCurrentChampionship('The event was deleted, but refreshing the championship failed');
        if (selectedEventId === eventId) setSelectedEventId(null);
      } catch (error) {
        addNotification('error', failureMessage(error, 'Failed to delete the event'));
      }
    },
    [addNotification, refreshCurrentChampionship, selectedEventId, setSelectedEventId],
  );

  /** Resolves the saved participants, or null when nothing was saved. */
  const saveEventParticipants = useCallback(
    async (rows: SaveParticipantsPayload['participants']) => {
      if (!selectedEventId) return null;

      const submittedParticipantIds = new Set(rows.flatMap((row) => (row.id ? [row.id] : [])));
      const participantIdsToDelete = participants
        .filter((participant) => !submittedParticipantIds.has(participant.id))
        .map((participant) => participant.id);
      if (participantIdsToDelete.length > 0) {
        const confirmed = await useConfirmDialogStore
          .getState()
          .openConfirm(
            `Delete ${participantIdsToDelete.length} participant(s)? Their firing-point assignments and confirmed results will also be deleted. This action cannot be undone.`,
          );
        if (!confirmed) return null;
      }

      try {
        const saved = unwrap(
          await saveParticipants({
            eventId: selectedEventId,
            participants: rows,
            ...(participantIdsToDelete.length > 0 ? { participantIdsToDelete } : {}),
          }),
          'Failed to save participants',
        );
        return saved.participants;
      } catch (error) {
        addNotification('error', failureMessage(error, 'Failed to save participants'));
        return null;
      }
    },
    [addNotification, participants, selectedEventId, saveParticipants],
  );

  /** Resolves whether the assignments were saved. */
  const saveEventAssignments = useCallback(
    async (rows: AssignmentRow[], previous: readonly AssignmentRow[]) => {
      if (!selectedEventId) return false;
      try {
        // Saving replaces the entire event grid. An empty store can also mean its initial load failed.
        const [participantsLoaded, assignmentsLoaded] = await loadEventRoster(selectedEventId);
        if (!isMounted()) return false;
        unwrap(participantsLoaded);
        if (!sameAssignments(previous, unwrap(assignmentsLoaded).assignments)) {
          addNotification('error', 'Saved assignments changed. Review the latest grid before saving.');
          return false;
        }
        unwrap(
          await saveFiringPointAssignments({ eventId: selectedEventId, assignments: rows }),
          'Failed to save firing-point assignments',
        );
        return true;
      } catch (error) {
        addNotification('error', failureMessage(error, 'Failed to save firing-point assignments'));
        return false;
      }
    },
    [addNotification, isMounted, loadEventRoster, selectedEventId, saveFiringPointAssignments],
  );

  const exportEvidence = useCallback(async () => {
    if (!selectedChampionship) return;
    setExportingEvidence(true);
    try {
      const receipt = unwrap(
        await operationalArchivesService.exportCompetitionEvidence({ championshipId: selectedChampionship.id }),
      );
      if (receipt.status === 'COMPLETED') {
        addNotification('success', `Evidence bundle exported: ${receipt.fileName}`);
      }
    } catch (error) {
      addNotification('error', failureMessage(error, 'Failed to export the evidence bundle'));
    } finally {
      setExportingEvidence(false);
    }
  }, [addNotification, selectedChampionship]);

  return {
    exportingEvidence,
    openChampionship,
    openEvent,
    submitNewChampionship,
    submitChampionshipEdit,
    submitNewEvent,
    submitEventEdit,
    confirmAndDeleteEvent,
    saveEventParticipants,
    saveEventAssignments,
    exportEvidence,
  };
}
