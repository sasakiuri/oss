import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';

import type { PublishMqttResultsCommand, PublishResultsResponse } from './commands/PublishMqttResults';
import type { ConfirmResultsCommand } from './commands/ConfirmResults';
import type { ConfirmResultsResponse } from '@/shared/ipc/contracts';

// --- Command Tokens ---
/** Files a finished competition's results as its event's round requires (`FileCompetitionResultsHandler`). */
export const FileCompetitionResultsToken = defineCommand<PublishMqttResultsCommand, PublishResultsResponse>(
  'FileCompetitionResults',
);
export const ConfirmResultsToken = defineCommand<ConfirmResultsCommand, ConfirmResultsResponse>('ConfirmResults');
