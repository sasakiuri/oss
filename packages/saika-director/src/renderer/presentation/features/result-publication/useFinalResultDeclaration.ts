import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { resultPublicationService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { DeclareFinalResultsPayload } from '@/shared/ipc/contracts';

/**
 * Owns the Final declaration status of one event and the declaration command. One error covers the query and the
 * command; each clears it when it starts. The declaration stores the status it returns.
 */
export function useFinalResultDeclaration(eventId: string) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = useScopedQuery(eventId, {
    fetch: async () => unwrap(await resultPublicationService.getFinalDeclarationStatus({ eventId })),
    setError,
    failure: 'Failed to load the Final declaration status',
  });

  const declare = async (input: Omit<DeclareFinalResultsPayload, 'eventId'>) => {
    setSaving(true);
    setError(null);
    try {
      const response = await resultPublicationService.declareFinal({ eventId, ...input });
      status.set(unwrap(response));
    } catch (caught) {
      setError(errorMessage(caught, 'Failed to declare Final results'));
    } finally {
      setSaving(false);
    }
  };

  return { status: status.data, loading: status.loading, saving, error, declare };
}
