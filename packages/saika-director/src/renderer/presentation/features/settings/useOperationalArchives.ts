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
  const pendingQuery = useScopedQuery<PendingRestoreDto | null>('installation', {
    fetch: async () => unwrap(await operationalArchivesService.getPendingRestore()),
    setError: (message) => {
      if (message !== null) addNotification('error', message);
    },
  });
  const pending = pendingQuery.data;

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
    if (!candidate || !restoreConfirmed) return;
    setBusy(true);
    try {
      const response = await operationalArchivesService.scheduleRestore({
        candidateToken: candidate.candidateToken,
        confirmation: true,
      });
      pendingQuery.setNewest(unwrap(response));
      setCandidate(null);
      setRestoreConfirmed(false);
      addNotification('success', 'Restore staged. Restart Director to apply it.');
    } catch (error) {
      addNotification('error', errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const cancelRestore = async () => {
    setBusy(true);
    try {
      const response = await operationalArchivesService.cancelPendingRestore();
      const outcome = unwrap(response);
      pendingQuery.setNewest(null);
      addNotification('success', outcome.cancelled ? 'Pending restore cancelled' : 'No restore was pending');
    } catch (error) {
      addNotification('error', errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const commands = { createBackup, inspectRestore, scheduleRestore, cancelRestore };

  return { busy, candidate, pending, restoreConfirmed, setRestoreConfirmed, commands };
}
