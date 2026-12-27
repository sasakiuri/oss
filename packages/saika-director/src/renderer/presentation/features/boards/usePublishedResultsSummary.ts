// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { resultPublicationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';

export function usePublishedResultsSummary(eventId: string, resultScope: ResultBoardSnapshotDto['resultScope']) {
  const [error, setError] = useState<string | null>(null);
  const deadline = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scope = `${eventId}:${resultScope}`;
  useEffect(() => () => clearTimeout(deadline.current), [scope]);

  const { data } = useScopedQuery(scope, {
    setError,
    poll: { intervalMs: 2000 },
    fetch: async () => {
      const request = resultPublicationService.getBoardSnapshot({ eventId, resultScope });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('The results update timed out')), 10_000);
        deadline.current = timer;
      });
      try {
        const snapshot = unwrap(await Promise.race([request, timeout]));
        if (snapshot.eventId !== eventId || snapshot.resultScope !== resultScope) {
          throw new Error('The results update belongs to another event');
        }
        return snapshot;
      } finally {
        clearTimeout(timer);
      }
    },
  });

  // A new scope renders before its effect clears the previous visit's rows.
  const current = data?.eventId === eventId && data.resultScope === resultScope ? data : null;
  return { current, error };
}
