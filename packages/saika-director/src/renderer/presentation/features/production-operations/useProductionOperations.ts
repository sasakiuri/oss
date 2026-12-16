import { useCallback, useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { productionOperationsService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { ProductionOperationAssessmentDto, RecordProductionOperationPayload } from '@/shared/ipc/contracts';

interface ProductionOperationsScope {
  competitionId: string;
  competitionTypeId: string;
  roundName: string;
  phase: string;
}

/**
 * Owns the music and production assessment of one competition round, read when the scope changes, on `load` and
 * after each recorded operation, and the record command with its busy state. One error covers the read and the
 * command.
 */
export function useProductionOperations(scope: ProductionOperationsScope) {
  const [assessment, setAssessment] = useState<ProductionOperationAssessmentDto | null>(null);
  const { busy, error, setError, run } = useAsyncAction();

  const load = useCallback(async () => {
    setError(null);
    try {
      setAssessment(unwrap(await productionOperationsService.assess(scope)));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, [scope.competitionId, scope.competitionTypeId, scope.phase, scope.roundName]);

  useEffect(() => {
    void load();
  }, [load]);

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
      await load();
    });
  };

  return { assessment, busy, error, load, record };
}
