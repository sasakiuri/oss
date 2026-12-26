// SPDX-License-Identifier: Apache-2.0
import type { IpcMainInvokeEvent } from 'electron';

import type { LaneHandlers } from '@/main/shared-infra/ipc/IpcRouter';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { reportContract } from '@/shared/ipc/contracts';

import { createGetScoreSheetHandler } from './application/handlers/GetScoreSheetHandler';
import { createOpenPrintWindowHandler } from './application/handlers/OpenPrintWindowHandler';
import { GetScoreSheetToken, OpenPrintWindowToken } from './application/tokens';

export const reportModule = defineModule({
  name: 'report',
  deps: [
    'queryBus',
    'commandBus',
    'ipcRouter',
    'sessionRepository',
    'competitionRepository',
    'laneIdentity',
    'printWindowService',
  ],
  register({
    queryBus,
    commandBus,
    ipcRouter,
    sessionRepository,
    competitionRepository,
    laneIdentity,
    printWindowService,
  }) {
    queryBus.register(GetScoreSheetToken, createGetScoreSheetHandler(sessionRepository, laneIdentity));
    commandBus.register(
      OpenPrintWindowToken,
      createOpenPrintWindowHandler(printWindowService, sessionRepository, competitionRepository),
    );

    const reportHandlers: LaneHandlers<typeof reportContract> = {
      listPrinters: async () => printWindowService.listPrinters(),
      printReady: async (input, event) => {
        const { sender, senderFrame } = event as IpcMainInvokeEvent;
        if (senderFrame !== sender.mainFrame) return;
        printWindowService.markReady(sender.id, input.error);
      },
      getScoreSheet: async (input) => {
        return await queryBus.execute(GetScoreSheetToken, {
          sessionId: input.sessionId,
        });
      },
      openPrintWindow: async (input) => {
        await commandBus.execute(OpenPrintWindowToken, {
          sessionId: input.sessionId,
        });
      },
    };

    ipcRouter.register(reportContract, reportHandlers);
  },
});
