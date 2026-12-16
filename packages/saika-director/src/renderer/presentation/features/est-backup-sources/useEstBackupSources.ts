import { useEffect, useRef, useState } from 'react';

import { boardService, estBackupVerificationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { EstBackupSourceDto, EstBackupSourceSummaryDto } from '@/shared/ipc/contracts';

/**
 * Owns the retained backup sources of one event: the list, read again on a new `generation` and on `refresh`, and the
 * commands that use a source's records and print a source. One error covers the list and the commands; a read
 * replaced by a newer one changes nothing, and a source used after the panel unmounted is not handed on.
 */
export function useEstBackupSources(
  eventId: string,
  generation: number,
  onSelected: (source: EstBackupSourceDto) => void,
) {
  const [sources, setSources] = useState<EstBackupSourceSummaryDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    void estBackupVerificationService
      .listSources({ eventId })
      .then((result) => {
        if (cancelled) return;
        setSources(unwrap(result));
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(String(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, generation, refreshCount]);

  const commands = {
    refresh: () => setRefreshCount((value) => value + 1),
    /** Reads the source's records and hands them on when the source still belongs to this event. */
    select: async (sourceId: string) => {
      setBusy(true);
      try {
        const retained = unwrap(await estBackupVerificationService.getSource({ sourceId }));
        if (retained.eventId !== eventId || retained.id !== sourceId)
          throw new Error('The source belongs to another event');
        if (mounted.current) {
          onSelected(retained);
          setError(null);
        }
      } catch (caught) {
        if (mounted.current) setError(String(caught));
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    print: (sourceId: string) =>
      boardService
        .openEstBackupSourcePrint({ sourceId })
        .then((result) => {
          if (!result.success) setError(result.error.message);
        })
        .catch((caught: unknown) => setError(String(caught))),
  };

  return { sources, error, busy, commands };
}
