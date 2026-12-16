import { useEffect, useState } from 'react';

import { estBackupVerificationService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { EstBackupSourceDto } from '@/shared/ipc/contracts';

/**
 * Reads the retained backup source `sourceId` for printing. A new source clears the shown one and the error first; a
 * response that answers for another source is an error, and a response for a replaced source changes nothing.
 */
export function useEstBackupSourcePrint(sourceId: string | undefined) {
  const [source, setSource] = useState<EstBackupSourceDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setSource(null);
    setError(null);
    const load = async () => {
      if (!sourceId) throw new Error('No retained backup source was selected');
      const result = await estBackupVerificationService.getSource({ sourceId });
      const loaded = unwrap(result);
      if (loaded.id !== sourceId) throw new Error('The returned backup source does not match');
      if (!cancelled) setSource(loaded);
    };
    void load().catch((caught: unknown) => {
      if (!cancelled) setError(errorMessage(caught));
    });
    return () => {
      cancelled = true;
    };
  }, [sourceId]);
  return { source, error };
}
