import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { finalRecoveryFiringService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { IpcErrorDto } from '@sasakiuri/saika-ipc';

import type { FinalRecoveryFiringCommands } from './finalRecoveryCommands';

/**
 * Owns the isolated firing records of one Final recovery case and their commands, with one busy flag and one error.
 * A command clears the error; a failed query sets it but never clears a command error.
 */
export function useFinalRecoveryFiring(caseId: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const records = useScopedQuery(caseId, {
    fetch: async () => unwrap(await finalRecoveryFiringService.list({ caseId })),
    setError: (message) => {
      if (message !== null) setError(message);
    },
  });

  const execute = async (operation: () => Promise<{ success: boolean; error?: IpcErrorDto }>) => {
    setBusy(true);
    setError(null);
    try {
      unwrap(await operation(), 'Operation failed');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      await records.reload();
      setBusy(false);
    }
  };

  const commands: FinalRecoveryFiringCommands = {
    start: (intent) => execute(() => finalRecoveryFiringService.start(intent)),
    read: (id) => execute(() => finalRecoveryFiringService.read({ id })),
    cancel: (id, reason) => execute(() => finalRecoveryFiringService.cancel({ id, reason })),
  };

  return { runs: records.data ?? [], busy, error, commands };
}
