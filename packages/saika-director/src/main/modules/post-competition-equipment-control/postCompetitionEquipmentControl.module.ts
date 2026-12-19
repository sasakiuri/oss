import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { postCompetitionEquipmentControlContract } from '@/shared/ipc/contracts';

import { PostCompetitionEquipmentControlService } from './application/PostCompetitionEquipmentControlService';
import { ChampionshipEquipmentControlSubjectSource } from './infra/ChampionshipEquipmentControlSubjectSource';

export const postCompetitionEquipmentControlModule = defineModule({
  name: 'postCompetitionEquipmentControl',
  deps: ['equipmentChecks', 'ipcRouter', 'championshipRecordReader'],
  register({ equipmentChecks, ipcRouter, championshipRecordReader }) {
    const service = new PostCompetitionEquipmentControlService(
      equipmentChecks,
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
