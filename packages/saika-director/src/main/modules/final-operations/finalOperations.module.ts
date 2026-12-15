import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { finalOperationsContract } from '@/shared/ipc/contracts';

import { LiveFinalOperationService } from './application/LiveFinalOperationService';
import { ExecuteFinalScriptStepToken, FinalCompetitionTypeToken } from './domain/IFinalOperationMqttPorts';

export const finalOperationsModule = defineModule({
  name: 'finalOperations',
  deps: ['commandBus', 'queryBus', 'ipcRouter', 'finalOperationService'],
  register({ commandBus, queryBus, ipcRouter, finalOperationService: service }) {
    const live = new LiveFinalOperationService(service, {
      competitionTypeOf: (competitionId) => queryBus.execute(FinalCompetitionTypeToken, { competitionId }),
      executeStep: (input) => commandBus.execute(ExecuteFinalScriptStepToken, input),
    });
    ipcRouter.register(finalOperationsContract, {
      getByCompetition: async ({ competitionId }) => service.getByCompetition(competitionId),
      create: (input) => live.create(input),
      confirmStep: async (input) => service.confirmStep(input),
      executeStep: (input) => live.executeStep(input),
      skipStep: async (input) => service.skipStep(input),
      abort: async (input) => service.abort(input),
      startShootOff: async (input) => service.startShootOff(input),
      closeShootOffRound: async (input) => service.closeShootOffRound(input),
    });
  },
});
