import { useEffect } from 'react';

import { useChampionshipActions } from '@/renderer/presentation/hooks/useChampionshipActions';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { championshipService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';

import { refreshAfterCommand } from './useChampionshipScreenCommands';

/**
 * The championship list: the listed championships, read again whenever the list is shown, and the delete command.
 * A deletion asks first and reports its failure as an error notification.
 */
export function useChampionshipList() {
  const championships = useChampionshipStore((s) => s.championships);
  const { loadChampionships, setSelectedChampionship } = useChampionshipActions();

  useEffect(() => {
    let active = true;
    void Promise.resolve(loadChampionships()).catch((caught) => {
      if (active) {
        useNotificationStore.getState().addNotification('error', errorMessage(caught, 'Failed to load championships'));
      }
    });
    return () => {
      active = false;
    };
  }, [loadChampionships]);

  const confirmAndDelete = async (id: string) => {
    if (!(await useConfirmDialogStore.getState().openConfirm('Delete this championship?'))) return;
    const fallback = 'Failed to delete the championship';
    const notifyError = (message: string) => useNotificationStore.getState().addNotification('error', message);
    let failure: string | null;
    try {
      unwrap(await championshipService.delete({ id }), fallback);
      failure = null;
      await refreshAfterCommand(
        loadChampionships,
        'The championship was deleted, but refreshing the list failed',
        notifyError,
      );
      if (useChampionshipStore.getState().selectedChampionship?.id === id) setSelectedChampionship(null);
    } catch (error) {
      failure = error instanceof Error ? error.message : fallback;
    }
    if (failure !== null) notifyError(failure);
  };

  return { championships, confirmAndDelete };
}
