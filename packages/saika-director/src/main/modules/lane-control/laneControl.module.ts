import { defineModule, type ModuleOutput } from '@/main/shared-infra/module/ModuleDefinition';

// Query handlers
import { GetScoreSheetsHandler } from './application/queries/GetScoreSheetsHandler';
import { GetAllLaneControlsHandler } from './application/queries/GetAllLaneControlsHandler';
import { GetAllLanesHandler } from './application/queries/GetAllLanesHandler';

// IPC Contracts
import { laneControlContract, eventsContract } from '@/shared/ipc/contracts';

// Event listeners and forwarding
import { LaneConnectedHandler } from './application/LaneConnectedHandler';
import { LaneControlUpdatedTransformer } from './application/LaneControlUpdatedTransformer';

// Tokens
import { GetAllLaneControlsToken, GetScoreSheetsToken, GetAllLanesToken } from './application/tokens';

export const laneControlModule = defineModule({
  name: 'lane-control',
  deps: ['laneControlRepository', 'eventBus', 'queryBus', 'ipcRouter'],
  register(ctx): ModuleOutput {
    const { laneControlRepository, eventBus, queryBus, ipcRouter } = ctx;

    // === Query Handlers ===
    const getScoreSheets = new GetScoreSheetsHandler(laneControlRepository);
    const getAllLaneControls = new GetAllLaneControlsHandler(laneControlRepository);
    const getAllLanes = new GetAllLanesHandler(laneControlRepository);

    queryBus.register(GetScoreSheetsToken, async (input) => getScoreSheets.execute(input));
    queryBus.register(GetAllLaneControlsToken, async () => getAllLaneControls.execute());
    queryBus.register(GetAllLanesToken, async () => getAllLanes.execute());

    // === IPC Registration: Lane Control ===
    ipcRouter.register(laneControlContract, {
      getAll: () => queryBus.execute(GetAllLaneControlsToken, {}),
      getScoreSheets: (input) => queryBus.execute(GetScoreSheetsToken, input),
    });

    // === Domain Event Listeners ===

    const laneConnected = new LaneConnectedHandler(laneControlRepository, eventBus);
    eventBus.on('LaneConnected', (event) => laneConnected.handle(event));

    return {
      eventForwarding: [
        {
          eventType: 'LaneControlUpdated',
          transformer: new LaneControlUpdatedTransformer(),
        },
        {
          eventType: 'LaneTimerTick',
          channel: eventsContract.channels.laneTimerTick,
          extractPayload: (e) => ({
            laneId: e.laneId,
            remainingTime: e.remainingTime,
            phase: e.phase,
          }),
        },
        {
          eventType: 'LaneTimerExpired',
          channel: eventsContract.channels.laneTimerExpired,
          extractPayload: (e) => ({
            laneId: e.laneId,
            phase: e.phase,
          }),
        },
      ],
    };
  },
});
