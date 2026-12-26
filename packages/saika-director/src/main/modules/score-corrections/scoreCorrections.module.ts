// SPDX-License-Identifier: Apache-2.0
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { scoreCorrectionsContract } from '@/shared/ipc/contracts';

export const scoreCorrectionsModule = defineModule({
  name: 'scoreCorrections',
  deps: ['ipcRouter', 'scoreCorrectionService'],
  register({ ipcRouter, scoreCorrectionService: service }) {
    ipcRouter.register(scoreCorrectionsContract, {
      workspace: async (input) => service.workspace(input),
      preview: async (input) => service.preview(input),
      apply: async (input) => service.apply(input),
      withdraw: async (input) => service.withdraw(input),
    });
    return {};
  },
});
