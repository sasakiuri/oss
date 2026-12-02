import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { adjudicationCasesContract } from '@/shared/ipc/contracts';

import { AdjudicationCaseService } from './application/AdjudicationCaseService';
import { SqliteAdjudicationCaseRepository } from './infra/SqliteAdjudicationCaseRepository';

import { SqliteTeamRosterRequests } from './infra/SqliteTeamRosterRequests';

export const adjudicationCasesModule = defineModule({
  name: 'adjudicationCases',
  deps: ['database', 'ipcRouter'],
  register({ database, ipcRouter }) {
    const requests = new SqliteTeamRosterRequests(database);
    const service = new AdjudicationCaseService(new SqliteAdjudicationCaseRepository(database), requests);
    ipcRouter.register(adjudicationCasesContract, {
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
