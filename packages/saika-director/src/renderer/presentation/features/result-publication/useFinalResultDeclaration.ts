import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { resultPublicationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { DeclareFinalResultsPayload } from '@/shared/ipc/contracts';

/**
 * Owns the Final declaration status of one event and the declaration command. One error covers the query and the
 * command; each clears it when it starts. The declaration stores the status it returns.
 */
export function useFinalResultDeclaration(eventId: string) {
  const { busy: saving, error, setError, run } = useAsyncAction();
  const status = useScopedQuery(eventId, {
    fetch: async () => unwrap(await resultPublicationService.getFinalDeclarationStatus({ eventId })),
    setError,
    failure: 'Failed to load the Final declaration status',
  });

  const declare = async (input: Omit<DeclareFinalResultsPayload, 'eventId'>) => {
    await run(async () => {
      const response = await resultPublicationService.declareFinal({ eventId, ...input });
      status.set(unwrap(response));
    }, 'Failed to declare Final results');
  };

  return { status: status.data, loading: status.loading, saving, error, declare };
}
