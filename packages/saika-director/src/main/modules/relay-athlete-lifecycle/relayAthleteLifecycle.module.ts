import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { relayAthleteLifecycleContract } from '@/shared/ipc/contracts';

import { RelayAthleteLifecycleService } from './application/RelayAthleteLifecycleService';
import { IssfRelayAthleteLifecyclePolicy } from './domain/RelayAthleteLifecyclePolicy';
import { SqliteRelayAthleteLifecycleRepository } from './infra/SqliteRelayAthleteLifecycleRepository';

export const relayAthleteLifecycleModule = defineModule({
  name: 'relayAthleteLifecycle',
  deps: ['database', 'ipcRouter', 'runtimeOptions'],
  register({ database, ipcRouter, runtimeOptions }) {
    const service = new RelayAthleteLifecycleService(
      new SqliteRelayAthleteLifecycleRepository(database),
      new IssfRelayAthleteLifecyclePolicy(runtimeOptions.relayAthleteLifecycleMode),
    );
    ipcRouter.register(relayAthleteLifecycleContract, {
      record: (input) => service.record(input),
      assess: (input) => service.assess(input),
    });
  },
});
