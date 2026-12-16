import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { championshipService, estChampionshipInspectionsService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { ChampionshipDto, EstInspectionStartSettingsDto } from '@/shared/ipc/contracts';

const noChampionships: readonly ChampionshipDto[] = [];

/** Runs a query and rethrows its failure as text, `Error: …` for an error, which is how this panel shows it. */
async function failingAsText<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (caught) {
    throw new Error(String(caught));
  }
}

/**
 * Owns the EST inspection start policy of one competition: the stored settings, which the form edits in place until
 * they are saved, the championships to choose from, the inspection of the chosen championship, and the save command.
 * A query never clears the error and reports its failure there; the save clears it when it starts. A new inspection
 * request (another championship, Refresh inspection or a save) clears the shown inspection first. A new
 * `refreshSignal` value reads the stored settings, the championships and the inspection again and keeps them meanwhile;
 * the stored settings replace unsaved edits.
 */
export function useEstInspectionStart(
  competitionId: string,
  lanes: readonly { laneId: string }[],
  refreshSignal?: number,
) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [inspectionRequest, setInspectionRequest] = useState(0);
  const reportFailure = (message: string | null) => {
    if (message !== null) setError(message);
  };

  const start = useScopedQuery(competitionId, {
    fetch: () =>
      failingAsText(async () => {
        const [config, all] = await Promise.all([
          estChampionshipInspectionsService.getStartSettings({ competitionId }),
          championshipService.getAll(),
        ]);
        const settings = unwrap(config);
        return { settings, championships: unwrap(all).championships };
      }),
    setError: reportFailure,
    refreshSignal,
  });
  const settings = start.data?.settings ?? null;
  const championshipId = settings?.championshipId;
  const inspection = useScopedQuery(`${championshipId ?? ''}:${inspectionRequest}`, {
    fetch: () =>
      failingAsText(async () =>
        championshipId ? unwrap(await estChampionshipInspectionsService.get({ championshipId })) : null,
      ),
    setError: reportFailure,
    refreshSignal,
  });

  /** Edits the settings draft; the saved notice no longer applies. */
  const update = (patch: Partial<EstInspectionStartSettingsDto>) => {
    start.set((current) => current && { ...current, settings: { ...current.settings, ...patch } });
    setSaved(false);
  };

  /** Saves the draft with the targets of the current Lanes only, then requests the inspection again. */
  const save = async () => {
    if (!settings) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const response = await estChampionshipInspectionsService.setStartSettings({
        ...settings,
        laneTargets: settings.laneTargets.filter((binding) => lanes.some((lane) => lane.laneId === binding.laneId)),
      });
      const stored = unwrap(response);
      start.set((current) => current && { ...current, settings: stored });
      setSaved(true);
      setInspectionRequest((value) => value + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return {
    settings,
    championships: start.data?.championships ?? noChampionships,
    championshipId,
    inspection: inspection.data,
    busy,
    error,
    saved,
    update,
    save,
    refreshInspection: () => setInspectionRequest((value) => value + 1),
  };
}
