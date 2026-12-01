import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { resultPublicationContract } from '@/shared/ipc/contracts';

import { ResultBoardSnapshotService } from './application/ResultBoardSnapshotService';
import { ResultPublicationService } from './application/ResultPublicationService';
import { toResultPublicationStatusDto } from './application/ResultPublicationDto';
import { readPublicationReviewSettings, writePublicationReviewSettings } from './application/publicationReviewSettings';

export const resultPublicationModule = defineModule({
  name: 'resultPublication',
  deps: [
    'appConfigService',
    'ipcRouter',
    'resultPublicationRepository',
    'officialSigningPolicy',
    'operatorAccessService',
    'resultPublicationReadiness',
    'resultPublicationPolicyResolver',
    'finalResultDeclarationService',
    'resultVerificationService',
  ],
  register({
    appConfigService,
    ipcRouter,
    resultPublicationRepository,
    officialSigningPolicy,
    operatorAccessService,
    resultPublicationReadiness,
    resultPublicationPolicyResolver,
    finalResultDeclarationService,
    resultVerificationService,
  }) {
    const service = new ResultPublicationService(
      resultPublicationRepository,
      resultPublicationReadiness,
      resultPublicationPolicyResolver,
      undefined,
      officialSigningPolicy,
    );
    const boards = new ResultBoardSnapshotService(resultVerificationService, service, finalResultDeclarationService);
    ipcRouter.register(resultPublicationContract, {
      getBoardSnapshot: ({ eventId, resultScope }) => boards.getSnapshot(eventId, resultScope),
      getReviewSettings: async () => readPublicationReviewSettings(appConfigService),
      setReviewSettings: async (input) => writePublicationReviewSettings(appConfigService, input),
      getStatus: async (input) =>
        toResultPublicationStatusDto(await service.getStatus(input.eventId, input.resultScope)),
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
      getFinalDeclarationStatus: ({ eventId }) => finalResultDeclarationService.getStatus(eventId),
      declareFinal: (input) => finalResultDeclarationService.declare(input),
    });
  },
});
