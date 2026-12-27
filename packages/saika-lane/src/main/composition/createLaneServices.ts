// SPDX-License-Identifier: Apache-2.0
import { BrowserWindow } from 'electron';

import { createShotRecordedHandler } from '@/main/modules/competition/application/CompetitionEventHandlers';

import { createCoreServices } from './createCoreServices';
import { createProcedureServices } from './createProcedureServices';
import type { ServiceRegistry } from './ServiceRegistry';

export interface LaneApplicationPaths {
  userDataPath: string;
  preloadPath: string;
  rendererDirectory: string;
  /** Whether the renderer may record shots without a target (unpackaged builds: development and E2E). */
  shotInjection: boolean;
}

/** Constructs services; module registration and window behavior are owned by createLaneApp. */
export function createLaneServices(mainWindow: BrowserWindow, paths: LaneApplicationPaths) {
  const core = createCoreServices(mainWindow, paths);
  const procedures = createProcedureServices(core);
  const registry = {
    database: core.database,
    commandBus: core.commandBus,
    queryBus: core.queryBus,
    eventBus: core.eventBus,
    ipcRouter: core.ipcRouter,
    storage: core.storage,
    membership: core.membership,
    laneAssignments: core.laneAssignments,
    sessionContextCache: core.sessionContextCache,
    startup: procedures.startup,
    settingsStore: core.settingsStore,
    laneIdentity: core.laneIdentity,
    usbManager: core.usbManager,
    sessionRepository: core.sessionRepository,
    connectionRepository: core.connectionRepository,
    competitionRepository: core.competitionRepository,
    competitionCatalog: core.competitionRepository,
    competitionTypes: core.competitionTypes,
    applyShotProgress: createShotRecordedHandler({
      competitionRepository: core.competitionRepository,
      eventBus: core.eventBus,
    }),
    printWindowService: core.printWindowService,
    adapterRegistry: core.adapterRegistry,
    timerService: procedures.timerService,
    competitionInterruptionControl: procedures.competitionInterruptionControl,
    competitionShootOffControl: core.competitionShootOffControl,
    qualificationRecovery: procedures.qualificationRecovery,
    safetyStopControl: procedures.safetyStopControl,
    laneSignals: procedures.laneSignals,
    mqttWorkflows: procedures.mqttWorkflows,
    timedTargetControl: procedures.timedTargetControl,
    competitionShootOffShotOutbox: procedures.competitionShootOffShotOutbox,
    shotObservationRepository: procedures.shotObservationRepository,
    timingProfileService: procedures.timingProfileService,
    mainWindow,
    userDataPath: paths.userDataPath,
    shotInjection: paths.shotInjection,
  } satisfies ServiceRegistry;
  return { registry };
}
