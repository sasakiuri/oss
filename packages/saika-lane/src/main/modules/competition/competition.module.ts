// SPDX-License-Identifier: Apache-2.0
import { assertSafetyStopCleared } from '@/main/modules/safety-stop';
import type { LaneHandlers } from '@/main/shared-infra/ipc/IpcRouter';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { competitionContract } from '@/shared/ipc/contracts';
import { isInterruptionStopped } from '@/shared/types/LaneInterruptionStatus';

import { competitionEventForwarding } from './application/competitionEventForwarding';
import {
  createPhaseChangedHandler,
  createTimedTargetSequenceChangedHandler,
} from './application/CompetitionEventHandlers';
import { createCompetitionStateReader, followCompetitionState } from './application/competitionStateFeed';
import { createAdvanceStageHandler } from './application/handlers/AdvanceStageHandler';
import { createEndStageHandler } from './application/handlers/EndStageHandler';
import { createFinishCompetitionHandler } from './application/handlers/FinishCompetitionHandler';
import { createGetCompetitionStateHandler } from './application/handlers/GetCompetitionStateHandler';
import { createGetCompetitionTypesHandler } from './application/handlers/GetCompetitionTypesHandler';
import { createSetAthleteTargetModeHandler } from './application/handlers/SetAthleteTargetModeHandler';
import { createStartCompetitionHandler } from './application/handlers/StartCompetitionHandler';
import { createStartNextSeriesHandler } from './application/handlers/StartNextSeriesHandler';
import { createStartStageHandler } from './application/handlers/StartStageHandler';
import { SessionLifecycleService } from './application/SessionLifecycleService';
import {
  AdvanceStageToken,
  EndStageToken,
  FinishCompetitionToken,
  GetCompetitionStateToken,
  SetAthleteTargetModeToken,
  GetCompetitionTypesToken,
  StartCompetitionToken,
  StartNextSeriesToken,
  StartStageToken,
} from './application/tokens';

export const competitionModule = defineModule({
  name: 'competition',
  deps: [
    'membership',
    'safetyStopControl',
    'startup',
    'commandBus',
    'queryBus',
    'eventBus',
    'sessionRepository',
    'competitionRepository',
    'ipcRouter',
    'timerService',
    'competitionInterruptionControl',
    'competitionTypes',
  ],
  register({
    membership,
    safetyStopControl,
    startup,
    commandBus,
    queryBus,
    eventBus,
    sessionRepository,
    competitionRepository,
    ipcRouter,
    timerService,
    competitionInterruptionControl,
    competitionTypes,
  }) {
    // 1. Instantiate SessionLifecycleService
    const sessionLifecycle = new SessionLifecycleService(sessionRepository, eventBus);

    // 2. Register CQRS handlers (7 commands + 2 queries)
    commandBus.register(
      StartCompetitionToken,
      createStartCompetitionHandler(competitionTypes, competitionRepository, sessionRepository, eventBus),
    );
    commandBus.register(StartStageToken, createStartStageHandler(competitionRepository, sessionLifecycle, eventBus));
    commandBus.register(StartNextSeriesToken, createStartNextSeriesHandler(competitionRepository, eventBus));
    commandBus.register(
      AdvanceStageToken,
      createAdvanceStageHandler(competitionRepository, sessionLifecycle, eventBus),
    );
    commandBus.register(
      FinishCompetitionToken,
      createFinishCompetitionHandler(competitionRepository, sessionLifecycle, eventBus),
    );
    commandBus.register(EndStageToken, createEndStageHandler(competitionRepository, eventBus));
    commandBus.register(
      SetAthleteTargetModeToken,
      createSetAthleteTargetModeHandler(
        competitionRepository,
        eventBus,
        competitionInterruptionControl,
        sessionRepository,
      ),
    );
    queryBus.register(
      GetCompetitionStateToken,
      createGetCompetitionStateHandler(competitionRepository, sessionRepository, competitionInterruptionControl),
    );
    queryBus.register(GetCompetitionTypesToken, createGetCompetitionTypesHandler(competitionTypes));

    // 3. Register event listeners
    eventBus.on('PhaseChanged', createPhaseChangedHandler({ competitionRepository, timerService }));
    eventBus.on(
      'TimedTargetSequenceChanged',
      createTimedTargetSequenceChangedHandler({ competitionRepository, eventBus }),
    );

    // 4. Register IPC handlers
    const requireLocalProgress = async (
      action: 'startCompetition' | 'startStage' | 'startNextSeries' | 'advanceStage' | 'endStage',
    ) => {
      // While joined, Director alone runs the competition; its commands do not pass through these handlers.
      if (membership.snapshot.competitionId !== null) {
        throw new Error('Competition progress is controlled by Director');
      }
      const ready = await startup.snapshot();
      const active = await competitionRepository.findActive();
      const interruption = active ? competitionInterruptionControl.get(active.id) : null;
      if (
        ready.timingRecoveryRequired ||
        (ready.status !== 'READY' && !(action === 'startCompetition' && ready.canChooseType && !active)) ||
        isInterruptionStopped(interruption?.status)
      ) {
        throw new Error('Restore or finish the saved run before starting again');
      }
      if (action === 'startCompetition' || action === 'startStage' || action === 'startNextSeries')
        assertSafetyStopCleared(safetyStopControl, action);
    };
    const readCompetitionState = createCompetitionStateReader(queryBus, timerService);
    const competitionHandlers: LaneHandlers<typeof competitionContract> = {
      startCompetition: async (input) => {
        await requireLocalProgress('startCompetition');
        const result = await commandBus.execute(StartCompetitionToken, {
          competitionTypeId: input.competitionTypeId,
        });
        return { competitionId: result.competitionId, sessionId: result.sessionId };
      },
      startStage: async (input) => {
        await requireLocalProgress('startStage');
        const result = await commandBus.execute(StartStageToken, {
          competitionId: input.competitionId,
        });
        return { sessionId: result.sessionId };
      },
      startNextSeries: async (input) => {
        await requireLocalProgress('startNextSeries');
        await commandBus.execute(StartNextSeriesToken, {
          competitionId: input.competitionId,
        });
      },
      advanceStage: async (input) => {
        await requireLocalProgress('advanceStage');
        await commandBus.execute(AdvanceStageToken, {
          competitionId: input.competitionId,
        });
      },
      endStage: async (input) => {
        await requireLocalProgress('endStage');
        await commandBus.execute(EndStageToken, {
          competitionId: input.competitionId,
        });
      },
      finishCompetition: async (input) => {
        await startup.snapshot();
        if (membership.snapshot.competitionId !== null || safetyStopControl.isStopped())
          throw new Error('Clear Director membership and the safety stop before finishing the saved run');
        await commandBus.execute(FinishCompetitionToken, {
          competitionId: input.competitionId,
        });
        competitionInterruptionControl.clear(input.competitionId);
      },
      setAthleteTargetMode: async (input) => commandBus.execute(SetAthleteTargetModeToken, input),
      getCompetitionState: (input) => readCompetitionState(input.competitionId),
      getCompetitionTypes: async () => {
        return await queryBus.execute(GetCompetitionTypesToken, undefined);
      },
    };

    ipcRouter.register(competitionContract, competitionHandlers);

    const stopFollowing = followCompetitionState({
      eventBus,
      competitions: competitionRepository,
      readState: readCompetitionState,
    });
    return { eventForwarding: competitionEventForwarding, dispose: stopFollowing };
  },
});
