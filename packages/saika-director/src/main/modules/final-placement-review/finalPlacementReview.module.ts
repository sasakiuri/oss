import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { finalPlacementReviewContract } from '@/shared/ipc/contracts';

import { FinalPlacementReviewService } from './application/FinalPlacementReviewService';
import { FinalPlacingReturnService } from './application/FinalPlacingReturnService';
import { SqliteFinalPlacingReturnRepository } from './infra/SqliteFinalPlacingReturnRepository';

export const finalPlacementReviewModule = defineModule({
  name: 'finalPlacementReview',
  deps: [
    'database',
    'ipcRouter',
    'finalResultsReader',
    'finalPlacementReviewRepository',
    'eventEvidenceOriginals',
    'championshipRecordReader',
    'eventResultRows',
  ],
  register({
    database,
    ipcRouter,
    finalResultsReader,
    finalPlacementReviewRepository,
    eventEvidenceOriginals,
    championshipRecordReader,
    eventResultRows,
  }) {
    const returns = new FinalPlacingReturnService(
      new SqliteFinalPlacingReturnRepository(database),
      eventEvidenceOriginals,
      { championshipRecordReader, eventResultRows },
    );
    const service = new FinalPlacementReviewService(
      finalResultsReader,
      finalPlacementReviewRepository,
      (id, snapshot) => returns.forReview(id, snapshot),
    );
    ipcRouter.register(finalPlacementReviewContract, {
      getPlacingReturns: async ({ eventId }) => returns.list(eventId),
      filePlacingReturn: async (input) => returns.file(input, finalResultsReader.getSnapshot(input.eventId)),
      getStatus: ({ eventId }) => service.getStatus(eventId),
      record: (input) => service.record(input),
      revoke: (input) => service.revoke(input),
    });
  },
});
