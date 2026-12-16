import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';

// Command handlers
import { PublishMqttResultsHandler } from './application/commands/PublishMqttResultsHandler';
import { PublishMqttFinalResultsHandler } from './application/commands/PublishMqttFinalResultsHandler';
import { PublishMqttMixedTeamFinalResultsHandler } from './application/commands/PublishMqttMixedTeamFinalResultsHandler';
import { FileCompetitionResultsHandler } from './application/commands/FileCompetitionResultsHandler';
import { ConfirmResultsHandler } from './application/commands/ConfirmResultsHandler';

// IPC Contract & response types
import { resultsContract } from '@/shared/ipc/contracts';
import type {
  GetEventResultsResponse,
  GetRelayResultsResponse,
  GetFinalEventResultsResponse,
} from '@/shared/ipc/contracts';

// Command tokens: mqtt files results with FileCompetitionResultsToken; the IPC confirms through ConfirmResultsToken
import { FileCompetitionResultsToken, ConfirmResultsToken } from './application/tokens';

export const resultsModule = defineModule({
  name: 'results',
  deps: [
    'commandBus',
    'queryBus',
    'ipcRouter',
    'eventDefinitionReader',
    'resultRepository',
    'finalResultRepository',
    'mixedTeamFinalResultRepository',
    'competitionShotJournal',
    'shotObservationEvidenceJournal',
    'observationReviewService',
    'qualificationResultsReader',
    'finalResultsReader',
    'finalControlRepository',
    'mixedTeamFinalControlRepository',
  ],
  register(ctx) {
    const {
      commandBus,
      queryBus,
      ipcRouter,
      eventDefinitionReader,
      resultRepository,
      finalResultRepository,
      mixedTeamFinalResultRepository,
      competitionShotJournal,
      shotObservationEvidenceJournal,
      observationReviewService,
      qualificationResultsReader,
      finalResultsReader,
      finalControlRepository,
      mixedTeamFinalControlRepository,
    } = ctx;

    // 1. Command Handlers (token-based registration)
    const publishMqttResultsHandler = new PublishMqttResultsHandler(
      queryBus,
      eventDefinitionReader,
      resultRepository,
      competitionShotJournal,
      observationReviewService,
      shotObservationEvidenceJournal,
    );
    const publishMqttFinalResultsHandler = new PublishMqttFinalResultsHandler(
      queryBus,
      eventDefinitionReader,
      finalResultRepository,
      finalControlRepository,
    );
    const publishMqttMixedTeamFinalResultsHandler = new PublishMqttMixedTeamFinalResultsHandler(
      queryBus,
      eventDefinitionReader,
      mixedTeamFinalResultRepository,
      mixedTeamFinalControlRepository,
    );
    const confirmResultsHandler = new ConfirmResultsHandler(resultRepository);

    const fileCompetitionResultsHandler = new FileCompetitionResultsHandler(eventDefinitionReader, {
      qualification: publishMqttResultsHandler,
      final: publishMqttFinalResultsHandler,
      mixedTeamFinal: publishMqttMixedTeamFinalResultsHandler,
    });

    commandBus.register(FileCompetitionResultsToken, (input) => fileCompetitionResultsHandler.execute(input));
    commandBus.register(ConfirmResultsToken, async (input) => confirmResultsHandler.execute(input));

    // 2. IPC Registration — queries through public readers, commands via bus
    ipcRouter.register(resultsContract, {
      // --- Commands (delegated to handlers via CommandBus) ---
      confirm: (input) => commandBus.execute(ConfirmResultsToken, input),

      // --- Queries (inlined) ---

      getByRelay: async (input): Promise<GetRelayResultsResponse> => {
        const resultDtos = qualificationResultsReader.getByRelay(input.eventId, input.relayNumber);
        return {
          eventId: input.eventId,
          relayNumber: input.relayNumber,
          results: resultDtos,
        };
      },

      getByEvent: async (input): Promise<GetEventResultsResponse> => {
        const resultDtos = qualificationResultsReader.getByEvent(input.eventId);
        return {
          eventId: input.eventId,
          results: resultDtos,
        };
      },

      getFinalByEvent: async (input): Promise<GetFinalEventResultsResponse> => {
        return {
          eventId: input.eventId,
          results: finalResultsReader.getByEvent(input.eventId),
        };
      },
    });
  },
});
