import { useCallback, useMemo, useState, type ChangeEvent } from 'react';

import { useScopedQuery, type ScopeVisit } from '@/renderer/presentation/hooks/useScopedQuery';
import { boardService, resultsService, teamResultsService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { FinalRankedResultDto, MixedTeamFinalResultDto, RankedResultDto } from '@/shared/ipc/contracts';
import { Logger } from '@/shared/logging';

import { useNotificationStore } from '../../stores/ui/notifications.store';

const logger = Logger.create('ResultsView');

/** The results one read returns: an event's or relay's Qualification results, or both Final result lists. */
type RoundResults =
  | { readonly kind: 'qualification'; readonly results: RankedResultDto[] }
  | {
      readonly kind: 'final';
      readonly results: FinalRankedResultDto[];
      readonly mixedTeamResults: MixedTeamFinalResultDto[];
    };

const noQualificationResults: RankedResultDto[] = [];
const noFinalResults: FinalRankedResultDto[] = [];
const noMixedTeamResults: MixedTeamFinalResultDto[] = [];
const noRelays: number[] = [];

/** Reads the results of one event round, or of one relay of the Qualification. */
async function readRoundResults(eventId: string, isFinal: boolean, relay: number | 'all'): Promise<RoundResults> {
  if (isFinal) {
    // Either list failing fails the read; the Final failure is shown first.
    const [response, mixedResponse] = await Promise.all([
      resultsService.getFinalByEvent({ eventId }),
      teamResultsService.getMixedFinal({ eventId }),
    ]);
    const finalData = unwrap(response, 'Failed to load results');
    const mixedTeamResults = unwrap(mixedResponse, 'Failed to load Mixed Team results');
    return { kind: 'final', results: finalData.results, mixedTeamResults };
  }
  const response =
    relay === 'all'
      ? unwrap(await resultsService.getByEvent({ eventId }), 'Failed to load results')
      : unwrap(await resultsService.getByRelay({ eventId, relayNumber: relay }), 'Failed to load relay results');
  return { kind: 'qualification', results: response.results };
}

/**
 * The results of one event round as the results view shows them: the qualification results with their relay
 * filter, or the Final and Mixed Team Final results, the confirmation of qualification results and the print window.
 *
 * Each event round and relay is one visit of a scoped query: a new event or round resets the relay filter, and a
 * response or confirmation of an earlier visit changes nothing. A refresh keeps the shown results until they arrive.
 * A failed read shows its error; a failed confirmation keeps the results and shows `confirmError`, which the next read
 * clears. `loading` covers the reads and the confirmation.
 */
export function useResultsView(eventId: string, eventName: string | undefined, round: string) {
  const isFinal = round === 'Final';
  const roundScope = `${eventId}:${isFinal ? 'final' : 'qualification'}`;
  const [relayFilter, setRelayFilter] = useState<{ scope: string; value: number | 'all' }>({
    scope: roundScope,
    value: 'all',
  });
  const selectedRelay = !isFinal && relayFilter.scope === roundScope ? relayFilter.value : 'all';
  const [listedRelays, setListedRelays] = useState<{ scope: string; relays: number[] }>({
    scope: roundScope,
    relays: noRelays,
  });
  const availableRelays = listedRelays.scope === roundScope ? listedRelays.relays : noRelays;
  const [error, setError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  // The visit whose results are being confirmed; a confirmation shows as loading only within its visit.
  const [confirmingVisit, setConfirmingVisit] = useState<ScopeVisit | null>(null);
  const [printLoading, setPrintLoading] = useState(false);

  const query = useScopedQuery(`${roundScope}:${selectedRelay}`, {
    fetch: () => readRoundResults(eventId, isFinal, selectedRelay),
    // A read clears both the read error and a failed confirmation when it starts.
    setError: (message) => {
      setError(message);
      if (message === null) setConfirmError(null);
    },
    failure: isFinal || selectedRelay === 'all' ? 'Failed to load results' : 'Failed to load relay results',
    // The relays to filter by come from the results of the whole event.
    onData: (loaded) => {
      if (loaded.kind !== 'qualification' || selectedRelay !== 'all') return;
      const relays = [...new Set(loaded.results.map((result) => result.relayNumber))].sort((a, b) => a - b);
      setListedRelays({ scope: roundScope, relays });
    },
  });
  const { visit, reload } = query;
  const loaded = query.data;
  const results = loaded?.kind === 'qualification' ? loaded.results : noQualificationResults;
  const finalResults = loaded?.kind === 'final' ? loaded.results : noFinalResults;
  const mixedFinalResults = loaded?.kind === 'final' ? loaded.mixedTeamResults : noMixedTeamResults;
  const loading = query.loading || confirmingVisit === visit;

  const filteredResults = useMemo(
    () => (selectedRelay === 'all' ? results : results.filter((r) => r.relayNumber === selectedRelay)),
    [results, selectedRelay],
  );

  const seriesCount = useMemo(() => results.reduce((max, r) => Math.max(max, r.seriesScores.length), 0), [results]);

  const changeRelay = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      setRelayFilter({ scope: roundScope, value: value === 'all' ? 'all' : parseInt(value, 10) });
    },
    [roundScope],
  );

  /** Confirms the results; resolves the successful response, or null when it failed or the visit ended meanwhile. */
  const confirmResults = useCallback(
    async (confirmedEventId: string, resultIds: string[]) => {
      setConfirmingVisit(visit);
      setError(null);
      setConfirmError(null);
      try {
        const response = await resultsService.confirm({ eventId: confirmedEventId, resultIds });
        unwrap(response, 'Failed to confirm results');
        return visit.active ? response : null;
      } catch (err) {
        if (visit.active) setConfirmError(errorMessage(err, 'Failed to confirm results'));
        return null;
      } finally {
        setConfirmingVisit((current) => (current === visit ? null : current));
      }
    },
    [visit],
  );

  const print = useCallback(async () => {
    setPrintLoading(true);
    try {
      unwrap(
        await boardService.openResultsListPrint({
          eventId,
          eventName,
          relayNumber: selectedRelay === 'all' ? undefined : selectedRelay,
        }),
      );
    } catch (err) {
      logger.error('Error opening print window:', err);
      useNotificationStore.getState().addNotification('error', 'Failed to open the print window');
    } finally {
      setPrintLoading(false);
    }
  }, [eventId, eventName, selectedRelay]);

  return {
    isFinal,
    loading,
    error,
    confirmError,
    qualificationResults: results,
    filteredResults,
    seriesCount,
    selectedRelay,
    availableRelays,
    changeRelay,
    finalResults,
    mixedFinalResults,
    printLoading,
    print,
    confirmResults,
    /** Reads the shown results again and keeps them until they arrive. */
    refreshQualificationResults: () => void reload(),
    refreshFinalResults: reload,
  };
}

export type ResultsViewState = ReturnType<typeof useResultsView>;
