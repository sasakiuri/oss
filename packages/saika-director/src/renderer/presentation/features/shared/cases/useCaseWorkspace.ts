import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { type DataResponse, errorMessage, unwrap } from '@/renderer/services/serviceError';

/** What differs between case workspaces. The options are read when they are used. */
export interface CaseWorkspaceOptions<TData, TCase extends { readonly id: string }> {
  /** Reads the scope's cases with any records the forms need beside them. Throws on failure. */
  readonly load: () => Promise<TData>;
  /** The cases in the loaded data, oldest first. */
  readonly casesOf: (data: TData) => readonly TCase[];
  /** Cases the workspace selects by default: the newest such case, else the newest case. */
  readonly isDefaultCandidate: (record: TCase) => boolean;
  /** Error text when a query rejects with a value that is not an `Error`; without it, the value as text. */
  readonly loadFailure?: string;
  /** Error text when a command rejects with a value that is not an `Error`; without it, the value as text. */
  readonly mutationFailure?: string;
  /** A new value reloads the cases and keeps the forms and selection (see `useScopedQuery`). */
  readonly refreshSignal?: unknown;
}

const noCases: readonly never[] = [];

/**
 * Owns one scope's case list, selection, queries and command recovery.
 *
 * Each scope visit has its own lifetime (`useScopedQuery`): responses and commands of an earlier visit (A -> B -> A)
 * or an unmounted panel are ignored, and only the newest query updates the list. `scopeKey` must change whenever
 * `load` reads another scope.
 */
export function useCaseWorkspace<TData, TCase extends { readonly id: string }>(
  scopeKey: string,
  options: CaseWorkspaceOptions<TData, TCase>,
) {
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(options);
  latest.current = options;

  const query = useScopedQuery(scopeKey, {
    fetch: options.load,
    setError,
    failure: options.loadFailure,
    refreshSignal: options.refreshSignal,
    onData: (data) => {
      const listed = latest.current.casesOf(data);
      setSelectedCaseId((current) => {
        if (current && listed.some((record) => record.id === current)) return current;
        return (
          [...listed].reverse().find((record) => latest.current.isDefaultCandidate(record))?.id ??
          listed.at(-1)?.id ??
          null
        );
      });
    },
  });
  const { visit, reload: loadCases } = query;
  const commandState = useMemo(() => ({ mutating: false, selectionVersion: 0 }), [visit]);

  useEffect(() => {
    setSelectedCaseId(null);
    setSaving(false);
  }, [visit]);

  const selectCase = useCallback(
    (caseId: string) => {
      if (!visit.active) return;
      commandState.selectionVersion += 1;
      setSelectedCaseId(caseId);
    },
    [commandState, visit],
  );

  /** Runs one command at a time and reloads afterwards. Resolves `true` when it succeeded on this visit. */
  const runMutation = useCallback(
    async (operation: () => Promise<TCase>): Promise<boolean> => {
      if (!visit.active || commandState.mutating) return false;
      commandState.mutating = true;
      visit.invalidate();
      const selectionVersion = commandState.selectionVersion;
      setSaving(true);
      setError(null);
      try {
        const changed = await operation();
        if (!visit.active) return false;
        // A completed command must not undo a selection made while it was pending.
        if (selectionVersion === commandState.selectionVersion) setSelectedCaseId(changed.id);
        await loadCases();
        return visit.active;
      } catch (caught) {
        if (!visit.active) return false;
        const message = errorMessage(caught, latest.current.mutationFailure);
        // The command may have been recorded although its response was lost (a Lane command and a ledger append
        // cannot share a transaction). Reload before exposing the error; the form keeps its draft for a retry.
        await loadCases();
        if (visit.active) setError(message);
        return false;
      } finally {
        commandState.mutating = false;
        if (visit.active) setSaving(false);
      }
    },
    [commandState, loadCases, visit],
  );

  /** Resolve the bridge method only after the visit and concurrent-command checks pass. */
  function caseCommand<Input>(getMethod: () => (input: Input) => Promise<DataResponse<TCase>>) {
    return (input: Input) => runMutation(async () => unwrap(await getMethod()(input)));
  }

  const cases = query.data === null ? noCases : options.casesOf(query.data);
  return {
    data: query.data,
    cases,
    selectedCaseId,
    selectCase,
    selectedCase: cases.find((record) => record.id === selectedCaseId) ?? null,
    loading: query.loading,
    saving,
    error,
    /** Shows an error of another action in the workspace error; the next query or command clears it. */
    setError,
    loadCases,
    runMutation,
    caseCommand,
    visit,
  };
}
