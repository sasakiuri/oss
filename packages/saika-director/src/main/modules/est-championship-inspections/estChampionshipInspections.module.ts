import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { estChampionshipInspectionsContract } from '@/shared/ipc/contracts';

export const estChampionshipInspectionsModule = defineModule({
  name: 'estChampionshipInspections',
  deps: ['estInspectionService', 'ipcRouter', 'estInspectionStartService'],
  register({ estInspectionService: service, ipcRouter, estInspectionStartService }) {
    ipcRouter.register(estChampionshipInspectionsContract, {
      getStartSettings: async (input) => estInspectionStartService.getSettings(input.competitionId),
      setStartSettings: async (input) => estInspectionStartService.saveSettings(input),
      get: (input) => service.get(input.championshipId),
      createPlan: (input) => service.createPlan(input),
      record: (input) => service.record(input),
      revoke: (input) => service.revoke(input),
    });
  },
});
