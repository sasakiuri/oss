import { useEffect, useState } from 'react';

import { protestsService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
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
  const [snapshot, setSnapshot] = useState<PrintSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setSnapshot(null);
    setError(null);
    const load = async () => {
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
      if (!cancelled) {
        setSnapshot({ caseId: protestId, protest, parent, loadedAt: new Date().toISOString() });
      }
    };
    void load().catch((caught: unknown) => {
      if (!cancelled) setError(errorMessage(caught, 'Failed to load the protest record'));
    });
    return () => {
      cancelled = true;
    };
  }, [protestId, revision]);

  const refresh = () => {
    setSnapshot(null);
    setRevision((value) => value + 1);
  };

  return { snapshot, error, refresh };
}
