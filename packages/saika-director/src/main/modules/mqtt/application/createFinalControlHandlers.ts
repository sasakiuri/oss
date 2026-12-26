// SPDX-License-Identifier: Apache-2.0
import type { mqttContract } from '@/shared/ipc/contracts';
import type { DirectorMqttService } from './DirectorMqttService';

import type { RuntimeOperationGate } from '@/main/shared-infra/operations/RuntimeOperationGate';
import type { InferHandlers } from '@sasakiuri/saika-ipc';

interface Dependencies {
  readonly mqttService: Pick<DirectorMqttService, 'clearCompetitionCue'>;
  readonly controlled: RuntimeOperationGate['controlled'];
}

type Handlers = Pick<InferHandlers<typeof mqttContract>, 'clearFinalCue'>;

/** The Final control the renderer sends directly; Final script steps and retirements come from their ledgers. */
export function createFinalControlHandlers({ mqttService, controlled }: Dependencies): Handlers {
  return controlled<Handlers>({
    clearFinalCue: (input) => mqttService.clearCompetitionCue(input),
  });
}
