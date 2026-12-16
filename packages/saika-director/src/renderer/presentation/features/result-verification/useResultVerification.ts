import { useMemo, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { resultVerificationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  AddVerificationCheckPayload,
  ApproveResultListPayload,
  ResultScope,
  RevokeResultListApprovalPayload,
} from '@/shared/ipc/contracts';

/**
 * Result verification commands. Each reloads the status after it succeeded; `onSaved` runs before the reload and lets
 * a form clear its draft. Each resolves `true` when the command succeeded.
 */
export interface ResultVerificationCommands {
  addCheck: (input: AddVerificationCheckPayload) => Promise<boolean>;
  approve: (input: ApproveResultListPayload, onSaved: () => void) => Promise<boolean>;
  revokeApproval: (input: RevokeResultListApprovalPayload, onSaved: () => void) => Promise<boolean>;
}

/**
 * Owns the verification status of one result list, the selected result (by default the first required result that
 * has no qualifying check) and the commands. One busy flag and one error cover the commands; a query clears the error.
 */
export function useResultVerification(eventId: string, resultScope: ResultScope) {
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const { busy: saving, error, setError, run } = useAsyncAction();
  const {
    data: status,
    loading,
    reload: loadStatus,
  } = useScopedQuery(`${eventId}:${resultScope}`, {
    fetch: async () => unwrap(await resultVerificationService.getStatus({ eventId, resultScope })),
    setError,
    failure: 'Failed to load result verification status',
    onData: (loaded) =>
      setSelectedResultId((current) => {
        if (current && loaded.results.some((result) => result.resultId === current)) return current;
        return (
          loaded.results.find((result) => result.required && !result.currentCheck?.qualifies)?.resultId ??
          loaded.results.find((result) => result.required)?.resultId ??
          null
        );
      }),
  });

  const requiredResults = useMemo(() => status?.results.filter((result) => result.required) ?? [], [status]);
  const selectedResult = useMemo(
    () => status?.results.find((result) => result.resultId === selectedResultId) ?? null,
    [selectedResultId, status],
  );

  const commands: ResultVerificationCommands = {
    addCheck: (input) =>
      run(async () => {
        unwrap(await resultVerificationService.addCheck(input));
        await loadStatus();
      }, 'Failed to append the verification check'),
    approve: (input, onSaved) =>
      run(async () => {
        unwrap(await resultVerificationService.approve(input));
        onSaved();
        await loadStatus();
      }, 'Failed to approve the result list'),
    revokeApproval: (input, onSaved) =>
      run(async () => {
        unwrap(await resultVerificationService.revokeApproval(input));
        onSaved();
        await loadStatus();
      }, 'Failed to revoke the result-list approval'),
  };

  return {
    status,
    requiredResults,
    selectedResult,
    selectResult: setSelectedResultId,
    loading,
    saving,
    error,
    loadStatus,
    commands,
  };
}
