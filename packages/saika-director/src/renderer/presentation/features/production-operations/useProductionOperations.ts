import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { productionOperationsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { RecordProductionOperationPayload } from '@/shared/ipc/contracts';

interface ProductionOperationsScope {
  competitionId: string;
  competitionTypeId: string;
  roundName: string;
  phase: string;
}

/**
 * Owns the music and production assessment of one competition round, read when the scope changes, on `load` and
 * after each recorded operation, and the record command with its busy state. One error covers the read and the
 * command. A response for a replaced scope changes nothing.
 */
export function useProductionOperations(scope: ProductionOperationsScope) {
  const { competitionId, competitionTypeId, roundName, phase } = scope;
  const { busy, error, setError, run } = useAsyncAction();
  const query = useScopedQuery(`${competitionId}:${competitionTypeId}:${roundName}:${phase}`, {
    fetch: async () =>
      unwrap(await productionOperationsService.assess({ competitionId, competitionTypeId, roundName, phase })),
    setError,
  });

  /** Records `action` with the official and statement as entered, trimmed, then reads the assessment again. */
  const record = async (
    action: RecordProductionOperationPayload['action'],
    { officialName, statement }: { officialName: string; statement: string },
  ) => {
    await run(async () => {
      const response = await productionOperationsService.record({
        ...scope,
        action,
        officialName: officialName.trim(),
        statement: statement.trim(),
      });
      unwrap(response);
      await query.reload();
    });
  };

  return { assessment: query.data, busy, error, load: query.reload, record };
}
