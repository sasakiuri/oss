import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { startListsContract } from '@/shared/ipc/contracts';

import { StartListService } from './application/StartListService';
import { SqliteStartListRepository } from './infra/SqliteStartListRepository';

export const startListsModule = defineModule({
  name: 'startLists',
  deps: [
    'database',
    'ipcRouter',
    'participantEligibilityReader',
    'championshipRecordReader',
    'participantRepository',
    'firingPointAssignmentRepository',
  ],
  register({
    database,
    ipcRouter,
    participantEligibilityReader,
    championshipRecordReader,
    participantRepository,
    firingPointAssignmentRepository,
  }) {
    const service = new StartListService(
      new SqliteStartListRepository(database),
      {
        events: championshipRecordReader,
        participants: participantRepository,
        assignments: firingPointAssignmentRepository,
      },
      participantEligibilityReader,
    );
    ipcRouter.register(startListsContract, {
      list: async ({ eventId }) => service.list(eventId),
      createVersion: async (input) => service.createVersion(input),
      approveContent: async (input) => service.approveContent(input),
      approvePaperless: async (input) => service.approvePaperless(input),
      distribute: async (input) => service.distribute(input),
      voidVersion: async (input) => service.voidVersion(input),
      withdrawDistribution: async (input) => service.withdrawDistribution(input),
    });
  },
});
