import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { mqttService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { CompetitionStartReadinessDto } from '@/shared/ipc/contracts';

/**
 * The pre-start checks of one competition phase, read at once and every ten seconds, and again on `refresh`. The
 * assessment is cleared when the scope changes; a failed read clears it and shows the failure until a read succeeds.
 * `current` is the assessment of the shown scope only.
 */
export function useCompetitionStartReadiness(competitionId: string, phase: 'SIGHTING' | 'MATCH') {
  const [error, setError] = useState<string | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  // Each refresh is a new visit; a poll's success clears the shown failure.
  const query = useScopedQuery<CompetitionStartReadinessDto>(`${competitionId}:${phase}:${refreshCount}`, {
    fetch: async () => unwrap(await mqttService.getStartReadiness({ competitionId, phase })),
    setError,
    poll: { intervalMs: 10_000 },
  });
  // A failed read hides the assessment until a read succeeds.
  const assessment = error === null ? query.data : null;
  const current = assessment?.competitionId === competitionId && assessment.phase === phase ? assessment : null;
  return { current, error, refresh: () => setRefreshCount((value) => value + 1) };
}
