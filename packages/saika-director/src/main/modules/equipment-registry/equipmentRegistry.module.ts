import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { equipmentRegistryContract } from '@/shared/ipc/contracts';

import { EquipmentRegistryService } from './application/EquipmentRegistryService';
import { SqliteEquipmentRegistryRepository } from './infra/SqliteEquipmentRegistryRepository';

export const equipmentRegistryModule = defineModule({
  name: 'equipmentRegistry',
  deps: ['database', 'ipcRouter', 'athleteSanctionService'],
  register({ database, ipcRouter, athleteSanctionService }) {
    const service = new EquipmentRegistryService(new SqliteEquipmentRegistryRepository(database), (championshipId) =>
      athleteSanctionService
        .identities(championshipId)
        .map((identity) => ({ id: identity.id, name: identity.displayName, issfId: identity.issfId })),
    );
    ipcRouter.register(equipmentRegistryContract, {
      getWorkspace: async (input) => service.getWorkspace(input),
      saveEquipment: async (input) => service.saveEquipment(input),
      recordCalibration: async (input) => service.recordCalibration(input),
      recordInspection: async (input) => service.recordInspection(input),
      withdraw: async (input) => service.withdraw(input),
    });
  },
});
