import { RetireFinalistTransportToken } from '@/main/modules/final-control';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { mixedTeamFinalControlContract } from '@/shared/ipc/contracts';
import { MixedTeamFinalControlService } from './application/MixedTeamFinalControlService';
import { SqliteMixedTeamFinalControlRepository } from './infra/SqliteMixedTeamFinalControlRepository';

export const mixedTeamFinalControlModule = defineModule({
  name: 'mixedTeamFinalControl',
  deps: ['database', 'commandBus', 'ipcRouter', 'competitionTypeRegistry'],
  register({ database, commandBus, ipcRouter, competitionTypeRegistry }) {
    const service = new MixedTeamFinalControlService(
      new SqliteMixedTeamFinalControlRepository(database),
      competitionTypeRegistry,
      { retire: (input) => commandBus.execute(RetireFinalistTransportToken, input) },
    );
    ipcRouter.register(mixedTeamFinalControlContract, {
      list: async ({ competitionId }) => service.list(competitionId),
      assess: async (input) => service.assess(input),
      recordDecision: async (input) => service.recordDecision(input),
      retire: (input) => service.retire(input),
    });
  },
});
