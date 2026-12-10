import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { finalPlacementReviewContract } from '@/shared/ipc/contracts';

import { FinalPlacementReviewService } from './application/FinalPlacementReviewService';
import { SqliteFinalPlacingReturns } from './infra/SqliteFinalPlacingReturns';

export const finalPlacementReviewModule = defineModule({
  name: 'finalPlacementReview',
  deps: ['database', 'ipcRouter', 'finalResultsReader', 'finalPlacementReviewRepository'],
  register({ database, ipcRouter, finalResultsReader, finalPlacementReviewRepository }) {
    const returns = new SqliteFinalPlacingReturns(database);
    const service = new FinalPlacementReviewService(
      finalResultsReader,
      finalPlacementReviewRepository,
      (id, snapshot) => returns.forReview(id, snapshot),
    );
    ipcRouter.register(finalPlacementReviewContract, {
      getPlacingReturns: async ({ eventId }) => returns.list(eventId),
      filePlacingReturn: async (input) => returns.file(input, await finalResultsReader.getSnapshot(input.eventId)),
      getStatus: ({ eventId }) => service.getStatus(eventId),
      record: (input) => service.record(input),
      revoke: (input) => service.revoke(input),
    });
  },
});
