import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { protestsContract } from '@/shared/ipc/contracts';

import { ProtestService } from './application/ProtestService';

export const protestsModule = defineModule({
  name: 'protests',
  deps: ['ipcRouter', 'protestRepository'],
  register({ ipcRouter, protestRepository }) {
    const service = new ProtestService(protestRepository);
    ipcRouter.register(protestsContract, {
      list: (input) => service.list(input),
      getById: (input) => service.getById(input.caseId),
      create: (input) => service.create(input),
      recordEntry: (input) => service.recordEntry(input),
    });
  },
});
