import { useMemo } from 'react';

import { qualificationMalfunctionsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  AppendQualificationMalfunctionEntryPayload,
  CreateQualificationMalfunctionCasePayload,
} from '@/shared/ipc/contracts';

import { useCaseWorkspace } from '../shared/cases/useCaseWorkspace';

/**
 * Commands of the malfunction workspace. One busy flag and one error cover the query and every command. Each
 * resolves `true` when the command succeeded in the current workspace visit; a form then clears its draft.
 */
export interface QualificationMalfunctionCommands {
  readonly create: (payload: CreateQualificationMalfunctionCasePayload) => Promise<boolean>;
  readonly appendEntry: (payload: AppendQualificationMalfunctionEntryPayload) => Promise<boolean>;
}

/**
 * Owns a competition's malfunction cases on the shared case workspace: the query, the selection (the newest case
 * unless the selected one is still listed) and the commands.
 */
export function useQualificationMalfunctionCases(competitionId: string) {
  const workspace = useCaseWorkspace(competitionId, {
    load: async () => unwrap(await qualificationMalfunctionsService.listByCompetition({ competitionId })),
    casesOf: (cases) => cases,
    isDefaultCandidate: () => true,
  });
  const { cases, runMutation } = workspace;
  const linkedSignalIds = useMemo(
    () => new Set(cases.flatMap((value) => (value.sourceSignalId ? [value.sourceSignalId] : []))),
    [cases],
  );

  const commands: QualificationMalfunctionCommands = {
    create: (payload) => runMutation(async () => unwrap(await qualificationMalfunctionsService.create(payload))),
    appendEntry: (payload) =>
      runMutation(async () => unwrap(await qualificationMalfunctionsService.appendEntry(payload))),
  };

  return { ...workspace, linkedSignalIds, commands };
}
