import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { finalOperationsContract } from '@/shared/ipc/contracts';

import { FinalOperationStepExecutionService } from './application/FinalOperationStepExecutionService';
import { ExecuteFinalScriptStepToken } from './domain/IFinalScriptStepTransport';

export const finalOperationsModule = defineModule({
  name: 'finalOperations',
  deps: ['commandBus', 'ipcRouter', 'finalOperationService'],
  register({ commandBus, ipcRouter, finalOperationService: service }) {
    const steps = new FinalOperationStepExecutionService(service, {
      execute: (input) => commandBus.execute(ExecuteFinalScriptStepToken, input),
    });
    ipcRouter.register(finalOperationsContract, {
      getByCompetition: async ({ competitionId }) => service.getByCompetition(competitionId),
      create: async (input) => service.create(input),
      confirmStep: async (input) => service.confirmStep(input),
      executeStep: (input) => steps.execute(input),
      skipStep: async (input) => service.skipStep(input),
      abort: async (input) => service.abort(input),
      startShootOff: async (input) => service.startShootOff(input),
      closeShootOffRound: async (input) => service.closeShootOffRound(input),
    });
  },
});
