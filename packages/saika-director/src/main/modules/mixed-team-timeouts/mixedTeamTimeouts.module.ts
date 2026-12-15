import { FinalCompetitionTypeToken } from '@/main/modules/final-operations';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { mixedTeamTimeoutsContract } from '@/shared/ipc/contracts';
import { MixedTeamTimeoutService } from './application/MixedTeamTimeoutService';
import { SqliteMixedTeamTimeoutRepository } from './infra/SqliteMixedTeamTimeoutRepository';

export const mixedTeamTimeoutsModule = defineModule({
  name: 'mixedTeamTimeouts',
  deps: ['database', 'queryBus', 'ipcRouter', 'competitionTypeRegistry'],
  register({ database, queryBus, ipcRouter, competitionTypeRegistry }) {
    const service = new MixedTeamTimeoutService(
      new SqliteMixedTeamTimeoutRepository(database),
      competitionTypeRegistry,
      { competitionTypeOf: (competitionId) => queryBus.execute(FinalCompetitionTypeToken, { competitionId }) },
    );
    ipcRouter.register(mixedTeamTimeoutsContract, {
      list: ({ competitionId }) => service.list(competitionId),
      start: (input) => service.start(input),
      close: (input) => service.close(input),
    });
  },
});
