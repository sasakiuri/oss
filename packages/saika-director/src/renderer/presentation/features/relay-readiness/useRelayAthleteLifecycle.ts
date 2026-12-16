import { useCallback, useEffect, useMemo, useState } from 'react';

import { relayAthleteLifecycleService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { RelayAthleteLifecycleAssessmentDto } from '@/shared/ipc/contracts';

type LifecycleItem = RelayAthleteLifecycleAssessmentDto['items'][number];

interface RelayAthlete {
  laneId: string;
  laneLabel: string;
  athleteId: string;
  athleteName: string;
  athleteStartNumber: number;
}

/**
 * Owns the athlete lifecycle assessment of one relay and phase, read when the relay, the phase or the athletes on its
 * firing points change, on `load` and after each record, and the confirm and revoke command. `savingKey` names the
 * check being recorded. One error covers the read and the command; each clears it when it starts.
 */
export function useRelayAthleteLifecycle(
  competitionId: string,
  relayNumber: number,
  phase: 'PRE_RELAY' | 'POST_RELAY',
  athletes: readonly RelayAthlete[],
) {
  const [assessment, setAssessment] = useState<RelayAthleteLifecycleAssessmentDto | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const athletesKey = useMemo(
    () => athletes.map((athlete) => `${athlete.laneId}:${athlete.athleteId}`).join('|'),
    [athletes],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const response = await relayAthleteLifecycleService.assess({
        competitionId,
        relayNumber,
        phase,
        athletes: athletes.map(({ laneLabel: _laneLabel, ...athlete }) => athlete),
      });
      setAssessment(unwrap(response));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, [athletesKey, competitionId, phase, relayNumber]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Records `state` for the check with the official and statement as entered, trimmed, then reads again. */
  const record = async (
    item: LifecycleItem,
    state: 'CONFIRMED' | 'REVOKED',
    { officialName, statement }: { officialName: string; statement: string },
  ) => {
    const athlete = athletes.find(
      (candidate) => candidate.laneId === item.laneId && candidate.athleteId === item.athleteId,
    );
    if (!athlete) return;
    const key = `${item.requirement}:${item.laneId}:${item.athleteId}`;
    setSavingKey(key);
    setError(null);
    try {
      const response = await relayAthleteLifecycleService.record({
        competitionId,
        relayNumber,
        laneId: athlete.laneId,
        athleteId: athlete.athleteId,
        athleteName: athlete.athleteName,
        athleteStartNumber: athlete.athleteStartNumber,
        phase: item.phase,
        requirement: item.requirement,
        state,
        source: 'MANUAL',
        statement: statement.trim(),
        officialName: officialName.trim(),
      });
      unwrap(response);
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSavingKey(null);
    }
  };

  return { assessment, savingKey, error, load, record };
}
