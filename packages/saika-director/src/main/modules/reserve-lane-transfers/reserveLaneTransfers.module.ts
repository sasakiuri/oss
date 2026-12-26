// SPDX-License-Identifier: Apache-2.0
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { reserveLaneTransfersContract } from '@/shared/ipc/contracts';

import { ReserveLaneTransferService } from './application/ReserveLaneTransferService';
import {
  ResumeReserveLaneToken,
  ResumeReserveMatchToken,
  TransferReserveLaneToken,
} from './domain/IReserveTransferTransport';

export const reserveLaneTransfersModule = defineModule({
  name: 'reserveLaneTransfers',
  deps: ['ipcRouter', 'reserveTransferRepository', 'commandBus'],
  register({ ipcRouter, reserveTransferRepository, commandBus }) {
    const service = new ReserveLaneTransferService(reserveTransferRepository, {
      transfer: (input) => commandBus.execute(TransferReserveLaneToken, input),
      resume: (input) => commandBus.execute(ResumeReserveLaneToken, input),
      resumeMatch: (input) => commandBus.execute(ResumeReserveMatchToken, input),
    });
    ipcRouter.register(reserveLaneTransfersContract, {
      workspace: async (input) => service.workspace(input.competitionId),
      prepare: (input) => service.prepare(input),
      cancel: (input) => service.cancel(input),
      complete: (input) => service.complete(input),
      resume: (input) => service.resume(input),
      resumeMatch: (input) => service.resumeMatch(input.id),
    });
    return {};
  },
});
