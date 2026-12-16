import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { teamResultsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { TeamResultDto, TeamResultFormatDto } from '@/shared/ipc/contracts';

const noResults: readonly TeamResultDto[] = [];

/**
 * Owns the official qualification team results of one event in one format. A change of the format requests them
 * again and keeps the shown results meanwhile; only the newest response is stored. A request clears the error when it
 * starts.
 */
export function useTeamResults(eventId: string, format: TeamResultFormatDto) {
  const [error, setError] = useState<string | null>(null);
  const results = useScopedQuery(eventId, {
    fetch: async () => unwrap(await teamResultsService.getQualification({ eventId, format })),
    setError,
    failure: 'Failed to load team results',
    refreshSignal: format,
  });
  return { results: results.data ?? noResults, loading: results.loading, error, load: results.reload };
}
