// SPDX-License-Identifier: Apache-2.0
import { useRef } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { scoringDecisionsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  AddScoringDecisionPayload,
  RevokeScoringDecisionPayload,
  ScoringDecisionDto,
} from '@/shared/ipc/contracts';
import { isAggregateDeduction } from '@/shared/scoringDecisionTargets';

const noDecisions: ScoringDecisionDto[] = [];

/**
 * Owns the scoring decisions of one result: the decision history and the commands that append a decision or a
 * revocation. One busy flag and one error cover the commands and the history; each clears the error when it starts.
 * A command runs `onSaved` once the decision is recorded, then reloads the history and runs `onChanged`. Each command
 * resolves `true` when it succeeded.
 */
export function useScoringDecisions(
  resultId: string,
  resultScope: AddScoringDecisionPayload['resultScope'],
  onChanged: () => void,
) {
  const { busy, error, setError, run } = useAsyncAction();
  // A series or result total deduction is not idempotent by its target; a retry of the same draft keeps its ID.
  const pendingAggregate = useRef<{ payload: string; id: string } | null>(null);
  const history = useScopedQuery(`${resultId}:${resultScope}`, {
    fetch: async () => unwrap(await scoringDecisionsService.listByResult({ resultId, resultScope })).decisions,
    setError,
    failure: 'Failed to load scoring decisions',
  });

  const add = (payload: AddScoringDecisionPayload, onSaved: () => void) =>
    run(async () => {
      if (isAggregateDeduction(payload.applicationPolicy)) {
        const serialized = JSON.stringify(payload);
        if (pendingAggregate.current?.payload !== serialized) {
          pendingAggregate.current = { payload: serialized, id: crypto.randomUUID() };
        }
        payload = { ...payload, decisionId: pendingAggregate.current.id };
      }
      unwrap(await scoringDecisionsService.add(payload));
      pendingAggregate.current = null;
      onSaved();
      await history.reload();
      onChanged();
    }, 'Failed to append scoring decision');

  const revoke = (payload: RevokeScoringDecisionPayload, onSaved: () => void) =>
    run(async () => {
      unwrap(await scoringDecisionsService.revoke(payload));
      onSaved();
      await history.reload();
      onChanged();
    }, 'Failed to revoke scoring decision');

  return {
    decisions: history.data ?? noDecisions,
    loading: history.loading,
    busy,
    error,
    commands: { add, revoke },
  };
}
