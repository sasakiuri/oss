import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { resultPublicationContract } from '@/shared/ipc/contracts';

import { ResultNoticeService } from './application/ResultNoticeService';
import { SqliteResultNoticeRepository } from './infra/SqliteResultNoticeRepository';
import { toResultPublicationStatusDto } from './application/ResultPublicationDto';
import { readPublicationReviewSettings, writePublicationReviewSettings } from './application/publicationReviewSettings';

export const resultPublicationModule = defineModule({
  name: 'resultPublication',
  deps: [
    'database',
    'championshipRecordReader',
    'appConfigService',
    'ipcRouter',
    'operatorAccessService',
    'finalResultDeclarationService',
    'resultPublicationService',
    'resultBoardSnapshotService',
    'printableResultLists',
  ],
  register({
    database,
    championshipRecordReader,
    appConfigService,
    ipcRouter,
    operatorAccessService,
    finalResultDeclarationService,
    resultPublicationService: service,
    resultBoardSnapshotService: boards,
    printableResultLists,
  }) {
    const notices = new ResultNoticeService(new SqliteResultNoticeRepository(database), championshipRecordReader);
    ipcRouter.register(resultPublicationContract, {
      getNoticeRegister: async (input) => notices.read(input),
      prepareNotice: async (input) => notices.prepare(input, boards.getSnapshot(input.eventId, input.resultScope)),
      recordNotice: async (input) => notices.record(input, operatorAccessService.currentActor()),
      getBoardSnapshot: async ({ eventId, resultScope }) => boards.getSnapshot(eventId, resultScope),
      getPrintableList: async ({ eventId, relayNumber }) => printableResultLists.read(eventId, relayNumber),
      getReviewSettings: async () => readPublicationReviewSettings(appConfigService),
      setReviewSettings: async (input) => writePublicationReviewSettings(appConfigService, input),
      getStatus: async (input) => toResultPublicationStatusDto(service.getStatus(input.eventId, input.resultScope)),
      publishPreliminary: async (input) =>
        toResultPublicationStatusDto(
          await service.publishPreliminary(input, operatorAccessService.currentActor()?.id ?? null),
        ),
      recordDeadlineRuling: async (input) => toResultPublicationStatusDto(await service.recordDeadlineRuling(input)),
      registerProtest: async (input) => toResultPublicationStatusDto(await service.registerProtest(input)),
      resolveProtest: async (input) => toResultPublicationStatusDto(await service.resolveProtest(input)),
      publishOfficial: async (input) =>
        toResultPublicationStatusDto(
          await service.publishOfficial(input, operatorAccessService.currentActor()?.id ?? null),
        ),
      getFinalDeclarationStatus: async ({ eventId }) => finalResultDeclarationService.getStatus(eventId),
      declareFinal: (input) => finalResultDeclarationService.declare(input),
    });
  },
});
