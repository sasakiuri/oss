import { dirname, join } from 'path';

import { ISSF_2026_RULE_PACKS, JRSF_2026_RULE_PACKS, RulePackRegistry } from '@sasakiuri/saika-rules';
import { app } from 'electron';
import { UpdaterService } from '@sasakiuri/saika-updater/main';
import { registerUpdater } from '@/main/infrastructure/updater/registerUpdater';
import { rendererEventSender } from '@/main/shared-infra/ipc/rendererEvents';

import { AppConfigService } from '@/main/infrastructure/config/AppConfigService';
import { DatabaseManager } from '@/main/infrastructure/database/DatabaseManager';
import { WindowManager } from '@/main/infrastructure/window/WindowManager';
import { directorWindowAccess } from '@/main/infrastructure/window/boardAccess';
import { FinalOperationService } from '@/main/modules/final-operations';
import { LaneTimerService } from '@/main/modules/lane-control/infra/LaneTimerService';
import { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import { LoggingMiddleware } from '@/main/shared-infra/cqrs/middleware/LoggingMiddleware';
import { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { DomainEventForwarder } from '@/main/shared-infra/ipc/DomainEventForwarder';
import { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import { AppLifecycle } from '@/main/shared-infra/lifecycle/AppLifecycle';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import { ModuleLoader } from '@/main/shared-infra/module/ModuleLoader';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes/CompetitionTypeRegistry';
import { registerBuiltinCompetitionTypes } from '@/shared/competitionTypes/registerBuiltinCompetitionTypes';
import { Logger } from '@/shared/logging';

import { createBackupServices } from './createBackupServices';
import { createCompetitionServices } from './createCompetitionServices';
import { createEvidenceServices } from './createEvidenceServices';
import { createOperatorServices } from './createOperatorServices';
import { createPublicationServices } from './createPublicationServices';
import { createScoringServices } from './createScoringServices';
import { directorModules } from './modules';

import { createAppRuntime } from './createAppRuntime';
import { createOperationalSettingTargets } from './createOperationalSettingTargets';
import { readDirectorRuntimeOptions } from './readDirectorRuntimeOptions';

const logger = Logger.create('createApp');

/**
 * Services exposed to main.ts.
 */
export interface AppServices {
  readonly updater: UpdaterService;
  readonly windowManager: WindowManager;
  readonly domainEventForwarder: DomainEventForwarder;
  readonly lifecycle: AppLifecycle;
  readonly laneTimerService: LaneTimerService;
  readonly databaseManager: DatabaseManager;
  readonly appConfigService: AppConfigService;
}

/** The Director database file. A pending restore must be applied to this same path before the app opens it. */
export function directorDatabasePath(userDataPath: string): string {
  return join(userDataPath, 'saika.db');
}

/** Prevents duplicate side effects from double initialization. */
let initialized = false;

/**
 * Constructs the application.
 *
 * This function is not idempotent and cannot be called twice.
 *
 * @param preloadPath Absolute path to the preload script.
 * @returns AppServices instance.
 * @throws When called more than once.
 */
export function createApp(
  preloadPath: string,
  updateLifecycle: { beforeInstall: () => Promise<void>; onInstallError: (message: string) => void },
): AppServices {
  if (initialized) {
    const msg =
      'createApp() has already been called. Double initialization is not allowed because it causes duplicate side effects (console hooks, IPC handlers, event listeners).';
    logger.logError(msg, new Error(msg));
    throw new Error(msg);
  }
  initialized = true;

  // === Core Infrastructure ===
  const competitionTypeRegistry = new CompetitionTypeRegistry();
  registerBuiltinCompetitionTypes(competitionTypeRegistry);
  const eventBus = new TypedEventBus();

  // Database
  const userDataPath = app.getPath('userData');
  const appVersion = app.getVersion();
  const dbPath = directorDatabasePath(userDataPath);
  const databaseManager = new DatabaseManager(dbPath);
  const database = databaseManager.getDatabase();
  const appConfigService = new AppConfigService(database);

  // Window Manager
  const windowManager = new WindowManager(preloadPath, join(dirname(preloadPath), '../renderer'));
  const sendRendererEvent = rendererEventSender(windowManager);

  // CQRS
  const commandBus = new CommandBus();
  commandBus.use(new LoggingMiddleware(commandBus.kind));
  const queryBus = new QueryBus();
  queryBus.use(new LoggingMiddleware(queryBus.kind));

  // Each factory builds its services once; later factories and the registry take them from its result.
  const competition = createCompetitionServices({ database, competitionTypeRegistry });
  const operator = createOperatorServices({ ...competition, database, appVersion, appConfigService });
  const evidence = createEvidenceServices({ ...competition, userDataPath, database, appVersion, dbPath });

  const rulePackRegistry = new RulePackRegistry([...ISSF_2026_RULE_PACKS, ...JRSF_2026_RULE_PACKS]);
  const finalOperationService = new FinalOperationService(
    competition.finalOperationRepository,
    competitionTypeRegistry,
    rulePackRegistry,
  );

  const scoring = createScoringServices({ ...competition, database, competitionTypeRegistry });
  const backup = createBackupServices({ ...competition, ...scoring, database });
  const publication = createPublicationServices({
    ...competition,
    ...operator,
    ...evidence,
    ...scoring,
    ...backup,
    bookPublicationChanged: (championshipId, bookId) =>
      sendRendererEvent('resultsBookPublicationChanged', { championshipId, bookId }),
    database,
    rulePackRegistry,
  });

  // IPC Router
  const ipcRouter = new IpcRouter(
    directorWindowAccess(
      windowManager,
      (id) => competition.protestRepository.findCaseById(id),
      (eventId, relay) =>
        new Set(
          competition.firingPointAssignmentRepository
            .findByEventIdAndRelay(eventId, relay)
            .map((row) => row.participantId.value),
        ),
    ),
    operator.operatorAccessService,
  );
  const updater = new UpdaterService({
    isPackaged: app.isPackaged,
    currentVersion: appVersion,
    metadataNamespace: 'director',
    autoInstallOnAppQuit: false,
    beforeInstall: updateLifecycle.beforeInstall,
    onStateChange: (state) => {
      sendRendererEvent('appUpdateStateChanged', state);
      if (state.status === 'error') updateLifecycle.onInstallError(state.errorMessage ?? 'Unknown update error');
    },
    log: (level, message, details) => logger[level](message, details),
  });
  registerUpdater(ipcRouter, updater, windowManager);

  // Timer Service
  const laneTimerService = new LaneTimerService(competition.laneControlRepository, eventBus);

  // The factory results also hold adapters only other factories use; modules receive only their declared deps.
  const registry = {
    ...competition,
    ...operator,
    ...evidence,
    ...scoring,
    ...backup,
    ...publication,
    database,
    eventBus,
    commandBus,
    queryBus,
    ipcRouter,
    windowManager,
    laneTimerService,
    appConfigService,
    competitionTypeRegistry,
    finalOperationService,
    operationalSettingTargets: createOperationalSettingTargets({ ...operator, ...publication, appConfigService }),
    backupCaptureSources: { plans: backup.estBackupCapturePlans, events: competition.eventRepository },
    runtimeOptions: readDirectorRuntimeOptions(process.env, process.argv),
  } satisfies ServiceRegistry;

  // === Module Registration via ModuleLoader ===
  const moduleLoader = new ModuleLoader();
  const { lifecycleEntries, eventForwardingRules } = moduleLoader.load(directorModules, registry);

  const { lifecycle, domainEventForwarder } = createAppRuntime({
    eventBus,
    windowManager,
    laneControlRepository: competition.laneControlRepository,
    laneTimerService,
    databaseManager,
    lifecycleEntries,
    eventForwardingRules,
  });

  return {
    updater,
    windowManager,
    domainEventForwarder,
    lifecycle,
    laneTimerService,
    databaseManager,
    appConfigService,
  };
}

/**
 * Resets the initialization flag for tests.
 */
export function resetAppInitialization(): void {
  initialized = false;
}
