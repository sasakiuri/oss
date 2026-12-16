import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { estBackupVerificationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { EstBackupSourceDto } from '@/shared/ipc/contracts';

/**
 * Reads the retained backup source `sourceId` for printing. A new source clears the shown one and the error first; a
 * response that answers for another source is an error, and a response for a replaced source changes nothing.
 */
export function useEstBackupSourcePrint(sourceId: string | undefined) {
  const [error, setError] = useState<string | null>(null);
  const query = useScopedQuery<EstBackupSourceDto>(sourceId ?? '', {
    fetch: async () => {
      if (!sourceId) throw new Error('No retained backup source was selected');
      const loaded = unwrap(await estBackupVerificationService.getSource({ sourceId }));
      if (loaded.id !== sourceId) throw new Error('The returned backup source does not match');
      return loaded;
    },
    setError,
  });
  return { source: query.data, error };
}
