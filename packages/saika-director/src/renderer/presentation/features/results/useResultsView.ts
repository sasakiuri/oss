import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';

import { boardService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import { Logger } from '@/shared/logging';

import { useFinalResults, useResults } from '../../hooks/useResults';
import { useNotificationStore } from '../../stores/ui/notifications.store';

const logger = Logger.create('ResultsView');

/**
 * The results of one event round as the results view shows them: the qualification results with their relay
 * filter, or the Final and Mixed Team Final results, and the print window. A new event or round clears the
 * qualification results and resets the relay filter.
 */
export function useResultsView(eventId: string, eventName: string | undefined, round: string) {
  const isFinal = round === 'Final';

  const {
    results: qualificationResults,
    loading: qLoading,
    error: qError,
    confirmError,
    getEventResults,
    getRelayResults,
    confirmResults,
    clearResults,
  } = useResults();

  const {
    results: finalResults,
    mixedTeamResults: mixedFinalResults,
    loading: finalLoading,
    error: finalError,
    load: loadFinalResults,
    refresh: refreshFinalResults,
    cancel: cancelFinalResults,
  } = useFinalResults(eventId);

  const [relayFilter, setRelayFilter] = useState<{
    eventId: string;
    isFinal: boolean;
    value: number | 'all';
  }>({ eventId, isFinal, value: 'all' });
  const selectedRelay = relayFilter.eventId === eventId && relayFilter.isFinal === isFinal ? relayFilter.value : 'all';
  const [availableRelays, setAvailableRelays] = useState<number[]>([]);
  const [printLoading, setPrintLoading] = useState(false);

  const results = isFinal ? [] : qualificationResults;
  const loading = isFinal ? finalLoading : qLoading;
  const error = isFinal ? finalError : qError;

  useEffect(() => {
    if (relayFilter.eventId !== eventId || relayFilter.isFinal !== isFinal) {
      setRelayFilter({ eventId, isFinal, value: 'all' });
      setAvailableRelays([]);
    }
  }, [eventId, isFinal, relayFilter.eventId, relayFilter.isFinal]);

  useEffect(() => {
    clearResults();
  }, [eventId, isFinal, clearResults]);

  const filteredResults = useMemo(() => {
    if (isFinal) return [];
    if (selectedRelay === 'all') {
      return results;
    }
    return results.filter((r) => r.relayNumber === selectedRelay);
  }, [results, selectedRelay, isFinal]);

  const seriesCount = useMemo(() => {
    if (isFinal) return 0;
    return results.reduce((max, r) => Math.max(max, r.seriesScores.length), 0);
  }, [results, isFinal]);

  useEffect(() => {
    let cancelled = false;
    if (isFinal) {
      void loadFinalResults();
    } else {
      if (selectedRelay === 'all') {
        void getEventResults(eventId).then((data) => {
          if (cancelled || !data) return;
          const relays = new Set(data.results.map((result) => result.relayNumber));
          setAvailableRelays(Array.from(relays).sort((a, b) => a - b));
        });
      } else {
        void getRelayResults(eventId, selectedRelay);
      }
    }
    return () => {
      cancelled = true;
      if (isFinal) cancelFinalResults();
    };
  }, [eventId, selectedRelay, isFinal, getEventResults, getRelayResults, loadFinalResults, cancelFinalResults]);

  const changeRelay = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      setRelayFilter({
        eventId,
        isFinal,
        value: value === 'all' ? 'all' : parseInt(value, 10),
      });
    },
    [eventId, isFinal],
  );

  const refreshQualificationResults = useCallback(() => {
    if (selectedRelay === 'all') {
      void getEventResults(eventId);
    } else {
      void getRelayResults(eventId, selectedRelay);
    }
  }, [eventId, getEventResults, getRelayResults, selectedRelay]);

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
    refreshQualificationResults,
    refreshFinalResults,
  };
}

export type ResultsViewState = ReturnType<typeof useResultsView>;
