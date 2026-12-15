import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { finalControlContract } from '@/shared/ipc/contracts';
import { FinalControlService } from './application/FinalControlService';
import { RetireFinalistTransportToken } from './domain/IFinalistRetirementTransport';
import { SqliteFinalControlRepository } from './infra/SqliteFinalControlRepository';

export const finalControlModule = defineModule({
  name: 'finalControl',
  deps: ['database', 'commandBus', 'ipcRouter', 'competitionTypeRegistry'],
  register({ database, commandBus, ipcRouter, competitionTypeRegistry }) {
    const service = new FinalControlService(new SqliteFinalControlRepository(database), competitionTypeRegistry, {
      retire: (input) => commandBus.execute(RetireFinalistTransportToken, input),
    });
    ipcRouter.register(finalControlContract, {
      list: async ({ competitionId }) => service.list(competitionId),
      assess: async (input) => service.assess(input),
      recordDecision: async (input) => service.recordDecision(input),
      retire: (input) => service.retire(input),
      voidDecision: async (input) => service.voidDecision(input),
    });
  },
});
