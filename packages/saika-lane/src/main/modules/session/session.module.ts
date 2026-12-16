// SPDX-License-Identifier: MIT
import type { InferHandlers } from '@sasakiuri/saika-ipc';

import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Mode } from '@/main/modules/session/domain/Mode';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { sessionContract, shotInjectionContract } from '@/shared/ipc/contracts';

import { createGetSessionScoreHandler } from './application/handlers/GetSessionScoreHandler';
import { createGetShotHistoryHandler } from './application/handlers/GetShotHistoryHandler';
import { createRecordShotHandler } from './application/handlers/RecordShotHandler';
import { createResetSessionHandler } from './application/handlers/ResetSessionHandler';
import { createSwitchModeHandler } from './application/handlers/SwitchModeHandler';
import { sessionEventForwarding } from './application/sessionEventForwarding';
import {
  GetSessionScoreToken,
  GetShotHistoryToken,
  RecordShotToken,
  ResetSessionToken,
  SwitchModeToken,
} from './application/tokens';
import { ScoreDiscrepancyDetector } from './domain/ScoreDiscrepancyDetector';
import { CsvScoreDiscrepancyLogger } from './infra/CsvScoreDiscrepancyLogger';
import { ScoreCalculationServiceImpl } from './infra/ScoreCalculationServiceImpl';
import { ShotLogService } from './infra/ShotLogService';

export const sessionModule = defineModule({
  name: 'session',
  deps: [
    'commandBus',
    'queryBus',
    'eventBus',
    'sessionRepository',
    'competitionRepository',
    'applyShotProgress',
    'ipcRouter',
    'userDataPath',
    'shotObservationRepository',
    'shotInjection',
  ],
  register({
    commandBus,
    queryBus,
    eventBus,
    sessionRepository,
    competitionRepository,
    applyShotProgress,
    ipcRouter,
    userDataPath,
    shotObservationRepository,
    shotInjection,
  }) {
    const scoreService = new ScoreCalculationServiceImpl();
    const discrepancyLogger = new CsvScoreDiscrepancyLogger();
    const discrepancyDetector = new ScoreDiscrepancyDetector(discrepancyLogger);
    const shotLogService = new ShotLogService(userDataPath);

    // Subscribe ShotLogService to domain events
    eventBus.on('SessionStarted', (event) => shotLogService.handleSessionStarted(event));
    eventBus.on('ShotRecorded', (event) => shotLogService.handleShotRecorded(event));

    // Register CQRS handlers
    commandBus.register(
      RecordShotToken,
      createRecordShotHandler(sessionRepository, scoreService, eventBus, discrepancyDetector, applyShotProgress),
    );
    commandBus.register(SwitchModeToken, createSwitchModeHandler(sessionRepository, eventBus));
    commandBus.register(ResetSessionToken, createResetSessionHandler(sessionRepository, eventBus));

    queryBus.register(GetSessionScoreToken, createGetSessionScoreHandler(sessionRepository));
    queryBus.register(
      GetShotHistoryToken,
      createGetShotHistoryHandler(sessionRepository, shotObservationRepository, competitionRepository),
    );

    // Register IPC handlers via IpcRouter
    // E2E records shots without a target; the command skips shot routing, so installers never serve it.
    const shotInjectionHandlers: InferHandlers<typeof shotInjectionContract> = {
      recordShot: async (input) => {
        const impactPoint =
          input.impactPoint !== null ? new ImpactPoint(input.impactPoint.x, input.impactPoint.y) : null;
        const timestamp = new Date(input.timestamp);
        const competition = await competitionRepository.findBySessionId(input.sessionId);

        await commandBus.execute(RecordShotToken, {
          sessionId: input.sessionId,
          impactPoint,
          timestamp,
          ...(competition
            ? {
                competitionContext: {
                  competitionId: competition.id,
                  stageIndex: competition.currentStageIndex,
                  seriesIndex: competition.currentSeriesIndex,
                },
              }
            : {}),
        });
      },
    };
    if (shotInjection) ipcRouter.register(shotInjectionContract, shotInjectionHandlers);

    const sessionHandlers: InferHandlers<typeof sessionContract> = {
      switchMode: async (input) => {
        const mode = Mode.fromValue(input.mode);

        await commandBus.execute(SwitchModeToken, {
          sessionId: input.sessionId,
          mode,
        });
      },

      getSessionScore: async (input) => {
        return await queryBus.execute(GetSessionScoreToken, {
          sessionId: input.sessionId,
        });
      },

      getShotHistory: async (input) => {
        return await queryBus.execute(GetShotHistoryToken, {
          sessionId: input.sessionId,
        });
      },
    };

    ipcRouter.register(sessionContract, sessionHandlers);

    return { eventForwarding: sessionEventForwarding };
  },
});
