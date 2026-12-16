import { useEffect, useState } from 'react';

import { mqttService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { CompetitionStartReadinessDto } from '@/shared/ipc/contracts';

/**
 * The pre-start checks of one competition phase, read at once and every ten seconds, and again on `refresh`. The
 * assessment is cleared when the scope changes; a failed read clears it and shows the failure until a read succeeds.
 * `current` is the assessment of the shown scope only.
 */
export function useCompetitionStartReadiness(competitionId: string, phase: 'SIGHTING' | 'MATCH') {
  const [assessment, setAssessment] = useState<CompetitionStartReadinessDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setAssessment(null);
    setError(null);
    const load = async () => {
      try {
        const response = await mqttService.getStartReadiness({ competitionId, phase });
        if (disposed) return;
        setAssessment(unwrap(response));
        setError(null);
      } catch (caught) {
        if (disposed) return;
        setAssessment(null);
        setError(errorMessage(caught));
      } finally {
        if (!disposed) timer = setTimeout(() => void load(), 10_000);
      }
    };
    void load();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [competitionId, phase, refreshCount]);
  const current = assessment?.competitionId === competitionId && assessment.phase === phase ? assessment : null;
  return { current, error, refresh: () => setRefreshCount((value) => value + 1) };
}
