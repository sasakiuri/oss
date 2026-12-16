import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { boardService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';

/** Reads the configuration of this board or print window once; `loading` stays true until the read settled. */
export function useBoardWindowConfig() {
  const [error, setError] = useState<string | null>(null);
  const query = useScopedQuery('board-window', {
    fetch: async () => unwrap(await boardService.getConfig()) as BoardWindowConfig | null,
    setError,
    failure: 'Failed to load configuration',
  });
  return { config: query.data, loading: query.loading, error };
}
