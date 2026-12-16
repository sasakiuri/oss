import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { boardService, estBackupVerificationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { EstBackupSourceDto, EstBackupSourceSummaryDto } from '@/shared/ipc/contracts';

const noSources: readonly EstBackupSourceSummaryDto[] = [];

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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A failed read shows as text, `Error: …`, until a read succeeds; the listed sources stay meanwhile.
  const query = useScopedQuery<EstBackupSourceSummaryDto[]>(eventId, {
    fetch: async () => unwrap(await estBackupVerificationService.listSources({ eventId })),
    setError,
    clearsError: 'onSuccess',
    describeFailure: String,
    refreshSignal: generation,
  });
  const { visit } = query;

  const commands = {
    refresh: () => void query.reload(),
    /** Reads the source's records and hands them on when the source still belongs to this event. */
    select: async (sourceId: string) => {
      setBusy(true);
      try {
        const retained = unwrap(await estBackupVerificationService.getSource({ sourceId }));
        if (retained.eventId !== eventId || retained.id !== sourceId)
          throw new Error('The source belongs to another event');
        if (visit.active) {
          onSelected(retained);
          setError(null);
        }
      } catch (caught) {
        if (visit.active) setError(String(caught));
      } finally {
        if (visit.active) setBusy(false);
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

  return { sources: query.data ?? noSources, error, busy, commands };
}
