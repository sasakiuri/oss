import { useCallback, useEffect, useState } from 'react';

import { boardService, protestsService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { CreateProtestPayload, ProtestCaseDto, RecordProtestEntryPayload } from '@/shared/ipc/contracts';

import { useCaseWorkspace } from '../shared/cases/useCaseWorkspace';

/** Commands of the protest forms. Each throws on failure, so the form shows the error and keeps its draft. */
export interface ProtestCommands {
  readonly create: (payload: CreateProtestPayload) => Promise<ProtestCaseDto>;
  readonly recordEntry: (payload: RecordProtestEntryPayload) => Promise<void>;
}

/**
 * Owns an event's protest records on the shared case workspace: the query, the selection (the newest record unless
 * the selected one is still listed), the print request and the form commands. The panel has one alert: a print
 * request replaces the list error until the next reload.
 */
export function useProtestCases(scopeId: string) {
  const workspace = useCaseWorkspace(scopeId, {
    load: async (): Promise<readonly ProtestCaseDto[]> =>
      unwrap(await protestsService.list({ scopeType: 'EVENT', scopeId })),
    casesOf: (listed) => listed,
    isDefaultCandidate: () => true,
    loadFailure: 'Failed to load protest records',
    mutationFailure: 'Failed to update the protest record',
  });
  const { loadCases, visit } = workspace;
  // `undefined` means no print request since the last reload.
  const [printError, setPrintError] = useState<string | null>();
  useEffect(() => {
    setPrintError(undefined);
  }, [scopeId]);

  /** Reads the records again and shows the list error instead of a print error. */
  const reload = useCallback(async () => {
    if (!visit.active) return;
    setPrintError(undefined);
    await loadCases();
  }, [loadCases, visit]);

  const print = async (protestId: string) => {
    if (!visit.active) return;
    setPrintError(null);
    try {
      unwrap(await boardService.openProtestPrint({ protestId }));
    } catch (caught) {
      if (!visit.active) return;
      setPrintError(errorMessage(caught, 'Failed to open the protest print preview'));
    }
  };

  const commands: ProtestCommands = {
    create: async (payload) => unwrap(await protestsService.create(payload)),
    recordEntry: async (payload) => {
      unwrap(await protestsService.recordEntry(payload));
    },
  };

  return {
    ...workspace,
    error: printError === undefined ? workspace.error : printError,
    loadCases: reload,
    print,
    commands,
  };
}
