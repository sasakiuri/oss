import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { adjudicationCasesContract } from '@/shared/ipc/contracts';

import { AdjudicationCaseService } from './application/AdjudicationCaseService';
import { ElectronRosterRequestFiles } from './infra/ElectronRosterRequestFiles';
import { SqliteAdjudicationCaseRepository } from './infra/SqliteAdjudicationCaseRepository';

export const adjudicationCasesModule = defineModule({
  name: 'adjudicationCases',
  deps: ['database', 'ipcRouter', 'teamRosterRequests'],
  register({ database, ipcRouter, teamRosterRequests: requests }) {
    const service = new AdjudicationCaseService(new SqliteAdjudicationCaseRepository(database), requests);
    const files = new ElectronRosterRequestFiles();
    ipcRouter.register(adjudicationCasesContract, {
      exportRosterRequest: async ({ caseId }) => {
        const { content, digest } = requests.filedDocument(caseId);
        return (await files.save(caseId, content))
          ? { status: 'COMPLETED' as const, digest }
          : { status: 'CANCELLED' as const };
      },
      previewRosterRequest: async (input) => requests.preview(input),
      fileRosterRequest: async (input) => requests.file(input),
      list: async (input) => service.list(input),
      create: async (input) => service.create(input),
      appendEntry: async (input) => service.appendEntry(input),
      linkArtifact: async (input) => service.linkArtifact(input),
      unlinkArtifact: async (input) => service.unlinkArtifact(input),
    });
  },
});
