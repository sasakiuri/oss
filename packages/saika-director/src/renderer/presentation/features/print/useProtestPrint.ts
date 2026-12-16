import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { protestsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { ProtestCaseDto } from '@/shared/ipc/contracts';

interface PrintSnapshot {
  caseId: string;
  protest: ProtestCaseDto;
  parent: ProtestCaseDto | null;
  loadedAt: string;
}

/**
 * Reads the protest or appeal `protestId` for printing, with the original protest of an appeal, as one snapshot. A new
 * record and `refresh` clear the snapshot and the error and read again; a response for a replaced read changes
 * nothing.
 */
export function useProtestPrint(protestId: string | undefined) {
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const query = useScopedQuery<PrintSnapshot>(`${protestId ?? ''}:${revision}`, {
    fetch: async () => {
      if (!protestId) throw new Error('No protest or appeal was specified');
      const response = await protestsService.getById({ caseId: protestId });
      const protest = unwrap(response);
      if (protest.id !== protestId) throw new Error('The loaded protest does not match the requested record');
      let parent: ProtestCaseDto | null = null;
      if (protest.kind === 'APPEAL') {
        if (!protest.parentProtestId) throw new Error('The original protest reference is missing');
        const original = await protestsService.getById({ caseId: protest.parentProtestId });
        if (!original.success) throw new Error(`Cannot load the original protest: ${original.error.message}`);
        parent = original.data;
        if (
          parent.id !== protest.parentProtestId ||
          parent.scopeType !== protest.scopeType ||
          parent.scopeId !== protest.scopeId
        )
          throw new Error('The original protest does not match this appeal');
      }
      return { caseId: protestId, protest, parent, loadedAt: new Date().toISOString() };
    },
    setError,
    failure: 'Failed to load the protest record',
  });

  // Each refresh is a new visit: the snapshot is cleared until the new one arrives.
  const refresh = () => setRevision((value) => value + 1);

  return { snapshot: query.data, error, refresh };
}
