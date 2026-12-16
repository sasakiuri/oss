import { useEffect } from 'react';

import { useChampionshipActions } from '@/renderer/presentation/hooks/useChampionshipActions';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { unwrap } from '@/renderer/services/serviceError';

/**
 * The championship list: the listed championships, read again whenever the list is shown, and the delete command.
 * A deletion asks first and reports its failure as an error notification.
 */
export function useChampionshipList() {
  const championships = useChampionshipStore((s) => s.championships);
  const { loadChampionships, deleteChampionship } = useChampionshipActions();

  useEffect(() => {
    loadChampionships();
  }, [loadChampionships]);

  const confirmAndDelete = async (id: string) => {
    if (!(await useConfirmDialogStore.getState().openConfirm('Delete this championship?'))) return;
    const fallback = 'Failed to delete the championship';
    let failure: string | null;
    try {
      unwrap(await deleteChampionship(id), fallback);
      failure = null;
    } catch (error) {
      failure = error instanceof Error ? error.message : fallback;
    }
    if (failure !== null) useNotificationStore.getState().addNotification('error', failure);
  };

  return { championships, confirmAndDelete };
}
