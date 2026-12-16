import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { laneControlService } from '@/renderer/services';
import type { ScoreSheetDto } from '@/shared/ipc/contracts';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';

import { liveFinalResultRows, type FinalResultData } from './finalResultRows';

const noScoreSheets: ScoreSheetDto[] = [];
const noLanes: string[] = [];

/** What a score-sheet print window prints: the Lanes' score sheets, or else their live Final standings. */
type ScoreSheetPrint =
  | { readonly kind: 'sheets'; readonly scoreSheets: ScoreSheetDto[] }
  | { readonly kind: 'final'; readonly finalResults: FinalResultData[] };

/**
 * Reads what the score-sheet print window of `config` prints: the score sheets of its Lanes with the championship,
 * venue and event of the window, or, when there is none, the live Final standings of those Lanes. `loading` stays true
 * until the read settled; a window without Lanes or without printable data shows that as the error. A response for a
 * replaced window configuration changes nothing.
 */
export function useScoreSheetPrint(config: BoardWindowConfig) {
  const [error, setError] = useState<string | null>(null);
  const laneIds = config.laneIds ?? noLanes;
  const { championshipName, venue, eventName } = config;
  const query = useScopedQuery<ScoreSheetPrint>(JSON.stringify([laneIds, championshipName, venue, eventName]), {
    fetch: async () => {
      const qualResponse = await laneControlService.getScoreSheets({ laneIds });
      if (qualResponse.success && qualResponse.data.scoreSheets.length > 0) {
        const scoreSheets = qualResponse.data.scoreSheets.map((sheet) => ({
          ...sheet,
          championshipName,
          venue,
          eventName,
        }));
        return { kind: 'sheets', scoreSheets };
      }
      const unifiedResponse = await laneControlService.getAll();
      if (unifiedResponse.success && Array.isArray(unifiedResponse.data)) {
        const finalResults = liveFinalResultRows(unifiedResponse.data, laneIds);
        if (finalResults.length > 0) return { kind: 'final', finalResults };
      }
      throw new Error('No printable data was found');
    },
    setError,
    failure: 'Failed to retrieve score sheets',
    // A window without Lanes reads nothing.
    enabled: laneIds.length > 0,
  });
  const printed = query.data;
  return {
    scoreSheets: printed?.kind === 'sheets' ? printed.scoreSheets : noScoreSheets,
    finalResults: printed?.kind === 'final' ? printed.finalResults : null,
    loading: query.loading,
    error: laneIds.length === 0 ? 'No Lanes were selected for printing' : error,
  };
}
