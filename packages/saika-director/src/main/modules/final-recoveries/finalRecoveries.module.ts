import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { finalRecoveriesContract } from '@/shared/ipc/contracts';

import { FinalRecoveryService } from './application/FinalRecoveryService';

export const finalRecoveriesModule = defineModule({
  name: 'finalRecoveries',
  deps: ['ipcRouter', 'finalRecoveryRepository'],
  register({ ipcRouter, finalRecoveryRepository }) {
    const service = new FinalRecoveryService(finalRecoveryRepository);
    ipcRouter.register(finalRecoveriesContract, {
      bindAllowanceSubject: async (input) => service.bindAllowanceSubject(input),
      listByCompetition: async ({ competitionId }) => service.listByCompetition(competitionId),
      listByEvent: async ({ eventId }) => service.listByEvent(eventId),
      create: async (input) => service.create(input),
      appendEntry: async (input) => service.appendEntry(input),
    });
  },
});
