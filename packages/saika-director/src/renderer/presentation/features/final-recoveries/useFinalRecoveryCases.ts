import { finalOperationsService, finalRecoveriesService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';

import { useCaseWorkspace } from '../shared/cases/useCaseWorkspace';

import type { FinalRecoveryCommands } from './finalRecoveryCommands';

/**
 * Owns a competition's Final recovery cases and its Final run on the shared case workspace: the query, the selection
 * (the newest case unless the selected one is still listed) and the commands.
 */
export function useFinalRecoveryCases(competitionId: string) {
  const workspace = useCaseWorkspace(competitionId, {
    load: async () => {
      const [caseResponse, runResponse] = await Promise.all([
        finalRecoveriesService.listByCompetition({ competitionId }),
        finalOperationsService.getByCompetition({ competitionId }),
      ]);
      return { cases: unwrap(caseResponse), run: unwrap(runResponse) };
    },
    casesOf: (data) => data.cases,
    isDefaultCandidate: () => true,
  });
  const { runMutation } = workspace;

  const commands: FinalRecoveryCommands = {
    create: (payload) => runMutation(async () => unwrap(await finalRecoveriesService.create(payload))),
    bindAllowanceSubject: (payload) =>
      runMutation(async () => unwrap(await finalRecoveriesService.bindAllowanceSubject(payload))),
    appendEntry: (payload) => runMutation(async () => unwrap(await finalRecoveriesService.appendEntry(payload))),
  };

  return { ...workspace, run: workspace.data?.run ?? null, commands };
}
