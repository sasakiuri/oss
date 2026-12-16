import { useEffect, useMemo, useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { relayReadinessService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { RelayReadinessAssessmentDto, RelayStartSettingsDto } from '@/shared/ipc/contracts';
import type { IpcErrorDto } from '@sasakiuri/saika-ipc';

export type RelayReadinessItem = NonNullable<RelayReadinessAssessmentDto['items'][number]>;

/** The command key of a readiness record: its requirement and Lane. */
export function readinessItemKey(item: RelayReadinessItem): string {
  return `${item.requirement}:${item.laneId ?? 'range'}`;
}

/**
 * Owns the relay readiness of one competition: the start settings with the mode draft, the assessment of the given
 * relay, phase and Lanes, and the commands. A change of the relay, phase or Lanes, or a new `refreshSignal` value,
 * requests the data again and keeps it meanwhile. One error covers the query and the commands; each clears it when it
 * starts. The start settings are stored even when the assessment fails, which then reports its failure.
 */
export function useRelayReadiness(
  competitionId: string,
  relayNumber: number,
  phase: 'SIGHTING' | 'MATCH',
  lanes: readonly { laneId: string }[],
  refreshSignal?: number,
) {
  const [mode, setMode] = useState<RelayStartSettingsDto['mode']>('ADVISORY');
  const [assessment, setAssessment] = useState<RelayReadinessAssessmentDto | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const laneIds = useMemo(() => lanes.map((lane) => lane.laneId), [lanes]);

  const readiness = useScopedQuery(competitionId, {
    fetch: async () => {
      const [assessed, settings] = await Promise.all([
        relayReadinessService.assess({ competitionId, relayNumber, phase, laneIds }),
        relayReadinessService.getStartSettings({ competitionId }),
      ]);
      return { settings: unwrap(settings), assessed };
    },
    setError,
    refreshSignal: JSON.stringify([relayNumber, phase, laneIds, refreshSignal]),
    onData: ({ settings, assessed }) => {
      setMode(settings.mode);
      if (assessed.success) setAssessment(assessed.data);
      else setError(assessed.error.message);
    },
  });
  const { visit, reload: load } = readiness;

  useEffect(() => {
    setAssessment(null);
  }, [visit]);

  /** Runs a command under its key and reloads after it succeeded. */
  const execute = async (key: string, operation: () => Promise<{ success: boolean; error?: IpcErrorDto }>) => {
    setSavingKey(key);
    setError(null);
    try {
      unwrap(await operation());
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSavingKey(null);
    }
  };

  const saveStartSettings = () =>
    execute('start-settings', () => relayReadinessService.setStartSettings({ competitionId, relayNumber, mode }));

  const record = (
    item: RelayReadinessItem,
    state: 'CONFIRMED' | 'REVOKED',
    entry: { readonly officialName: string; readonly statement: string },
  ) =>
    execute(readinessItemKey(item), () =>
      relayReadinessService.record({
        competitionId,
        relayNumber,
        phase: item.phase,
        laneId: item.laneId,
        requirement: item.requirement,
        state,
        source: 'MANUAL',
        statement: entry.statement.trim(),
        officialName: entry.officialName.trim(),
      }),
    );

  return {
    startSettings: readiness.data?.settings ?? null,
    mode,
    setMode,
    assessment,
    savingKey,
    error,
    load,
    saveStartSettings,
    record,
  };
}
