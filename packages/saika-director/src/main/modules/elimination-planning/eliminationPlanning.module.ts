import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { eliminationPlanningContract } from '@/shared/ipc/contracts';

import { OutdoorEliminationPlanningService } from './application/OutdoorEliminationPlanningService';
import { ChampionshipEliminationPlanningSource } from './infra/ChampionshipEliminationPlanningSource';
import { SqliteOutdoorEliminationPlanRepository } from './infra/SqliteOutdoorEliminationPlanRepository';

export const eliminationPlanningModule = defineModule({
  name: 'eliminationPlanning',
  deps: ['database', 'championshipRecordReader', 'ipcRouter', 'competitionTypeRegistry'],
  register({ database, championshipRecordReader, ipcRouter, competitionTypeRegistry }) {
    const service = new OutdoorEliminationPlanningService(
      new SqliteOutdoorEliminationPlanRepository(database),
      new ChampionshipEliminationPlanningSource(championshipRecordReader),
      competitionTypeRegistry,
    );
    ipcRouter.register(eliminationPlanningContract, {
      list: async ({ eventId }) => service.list(eventId),
      create: async (input) => service.create(input),
      approve: async (input) => service.approve(input),
      announceQuotas: async (input) => service.announceQuotas(input),
      voidPlan: async (input) => service.voidPlan(input),
    });
  },
});
