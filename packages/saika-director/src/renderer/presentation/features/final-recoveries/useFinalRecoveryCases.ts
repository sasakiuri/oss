import { finalOperationsService, finalRecoveriesService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';

import { useCaseWorkspace } from '../shared/cases/useCaseWorkspace';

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
  const { caseCommand } = workspace;

  const commands = {
    create: caseCommand(() => finalRecoveriesService.create),
    bindAllowanceSubject: caseCommand(() => finalRecoveriesService.bindAllowanceSubject),
    appendEntry: caseCommand(() => finalRecoveriesService.appendEntry),
  };

  return { ...workspace, run: workspace.data?.run ?? null, commands };
}
