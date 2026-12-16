import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { postCompetitionEquipmentControlContract } from '@/shared/ipc/contracts';

import { PostCompetitionEquipmentControlService } from './application/PostCompetitionEquipmentControlService';
import { ChampionshipEquipmentControlSubjectSource } from './infra/ChampionshipEquipmentControlSubjectSource';
import { SqlitePostCompetitionEquipmentCheckRepository } from './infra/SqlitePostCompetitionEquipmentCheckRepository';

export const postCompetitionEquipmentControlModule = defineModule({
  name: 'postCompetitionEquipmentControl',
  deps: ['database', 'ipcRouter', 'championshipRecordReader'],
  register({ database, ipcRouter, championshipRecordReader }) {
    const service = new PostCompetitionEquipmentControlService(
      new SqlitePostCompetitionEquipmentCheckRepository(database),
      new ChampionshipEquipmentControlSubjectSource(championshipRecordReader),
    );
    ipcRouter.register(postCompetitionEquipmentControlContract, {
      list: async ({ championshipId }) => service.list(championshipId),
      select: async (input) => service.select(input),
      issueNotice: async (input) => service.issueNotice(input),
      recordTest: async (input) => service.recordTest(input),
      confirmFailure: async (input) => service.confirmFailure(input),
      voidCheck: async (input) => service.voidCheck(input),
    });
  },
});
