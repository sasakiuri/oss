import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { finalRecoveryFiringContract } from '@/shared/ipc/contracts';
import { AuthorizedFinalFiringSource } from './application/AuthorizedFinalFiringSource';
import { FinalRecoveryFiringService } from './application/FinalRecoveryFiringService';
import { FinalFiringContextToken, FinalFiringTransportToken } from './domain/IFinalFiringTransport';

export const finalRecoveryFiringModule = defineModule({
  name: 'finalRecoveryFiring',
  deps: ['ipcRouter', 'commandBus', 'queryBus', 'finalRecoveryRepository', 'finalFiringRepository'],
  register({ ipcRouter, commandBus, queryBus, finalRecoveryRepository, finalFiringRepository }) {
    const service = new FinalRecoveryFiringService(
      finalFiringRepository,
      new AuthorizedFinalFiringSource(finalRecoveryRepository, (competitionId, laneId) =>
        queryBus.execute(FinalFiringContextToken, { competitionId, laneId }),
      ),
      (input) => commandBus.execute(FinalFiringTransportToken, input),
    );
    ipcRouter.register(finalRecoveryFiringContract, {
      list: async ({ caseId }) => service.list(caseId),
      start: (input) => service.start(input),
      read: ({ id }) => service.read(id),
      cancel: ({ id, reason }) => service.cancel(id, reason),
    });
    return {};
  },
});
