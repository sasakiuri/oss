import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { operationalArchivesService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { PendingRestoreDto, RestoreCandidateDto } from '@/shared/ipc/contracts';

type ReadyCandidate = Extract<RestoreCandidateDto, { status: 'READY' }>;

/**
 * Owns the operational archives: the pending restore, read when the panel mounts, the inspected restore candidate with
 * its confirmation, and the backup and restore commands with one busy state. Outcomes and failures are reported as
 * notifications.
 */
export function useOperationalArchives() {
  const addNotification = useNotificationStore((state) => state.addNotification);
  const [busy, setBusy] = useState(false);
  const [candidate, setCandidate] = useState<ReadyCandidate | null>(null);
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  // An unavailable pending-restore check must not be mistaken for a confirmed empty slot.
  const pendingQuery = useScopedQuery<{ pending: PendingRestoreDto | null }>('installation', {
    fetch: async () => ({ pending: unwrap(await operationalArchivesService.getPendingRestore()) }),
    setError: (message) => {
      if (message !== null) addNotification('error', message);
    },
  });
  const pending = pendingQuery.data?.pending;
  const checkPending = async () => {
    pendingQuery.setNewest(null);
    await pendingQuery.reload();
  };

  const createBackup = async () => {
    setBusy(true);
    try {
      const response = await operationalArchivesService.createDatabaseBackup();
      const receipt = unwrap(response);
      if (receipt.status === 'COMPLETED') {
        addNotification('success', `Verified database backup created: ${receipt.inspection.fileName}`);
      }
    } catch (error) {
      addNotification('error', errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const inspectRestore = async () => {
    if (busy || pending !== null) return;
    setBusy(true);
    setCandidate(null);
    setRestoreConfirmed(false);
    try {
      const response = await operationalArchivesService.inspectRestoreCandidate();
      const inspected = unwrap(response);
      if (inspected.status === 'READY') setCandidate(inspected);
    } catch (error) {
      addNotification('error', errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const scheduleRestore = async () => {
    if (busy || pending !== null || !candidate?.compatible || !restoreConfirmed) return;
    setBusy(true);
    // The main process consumes this inspection token before it attempts to stage the backup.
    setCandidate(null);
    setRestoreConfirmed(false);
    try {
      const response = await operationalArchivesService.scheduleRestore({
        candidateToken: candidate.candidateToken,
        confirmation: true,
      });
      pendingQuery.setNewest({ pending: unwrap(response) });
      addNotification('success', 'Restore staged. Restart Director to apply it.');
    } catch (error) {
      addNotification('error', errorMessage(error));
      await checkPending();
    } finally {
      setBusy(false);
    }
  };

  const cancelRestore = async () => {
    if (busy || !pending) return;
    setBusy(true);
    try {
      const response = await operationalArchivesService.cancelPendingRestore();
      const outcome = unwrap(response);
      pendingQuery.setNewest({ pending: null });
      addNotification('success', outcome.cancelled ? 'Pending restore cancelled' : 'No restore was pending');
    } catch (error) {
      addNotification('error', errorMessage(error));
      await checkPending();
    } finally {
      setBusy(false);
    }
  };

  const commands = { createBackup, inspectRestore, scheduleRestore, cancelRestore, checkPending };

  return {
    busy,
    candidate,
    pending,
    checkingPending: pendingQuery.loading,
    restoreConfirmed,
    setRestoreConfirmed,
    commands,
  };
}
