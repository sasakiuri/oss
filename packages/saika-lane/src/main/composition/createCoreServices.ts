// SPDX-License-Identifier: Apache-2.0
import { join } from 'path';

import type { BrowserWindow } from 'electron';

import { CompetitionTypeRegistry } from '@/main/modules/competition/domain/CompetitionTypeRegistry';
import { ALL_COMPETITION_TYPES } from '@/main/modules/competition/domain/competitionTypes';
import { CompetitionRepositoryImpl } from '@/main/modules/competition/infra/CompetitionRepositoryImpl';
import { LocalCompetitionShootOffControl } from '@/main/modules/competition-shoot-off/infra/LocalCompetitionShootOffControl';
import { ConnectionRepositoryImpl } from '@/main/modules/connection/infra/ConnectionRepositoryImpl';
import { SessionContextCache } from '@/main/modules/connection/infra/SessionContextCache';
import { USBConnectionManager } from '@/main/modules/connection/infra/usb/USBConnectionManager';
import { DirectorMembership, LaneAssignments } from '@/main/modules/lane-assignment';
import { StoredLaneAssignment } from '@/main/modules/lane-assignment/infra/StoredLaneAssignment';
import { SqliteQualificationRecoveryAdjudicationRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryAdjudicationRepository';
import { PrintWindowService } from '@/main/modules/report/infra/PrintWindowService';
import { ReserveTransferCommandGuard } from '@/main/modules/reserve-lane-transfer/infra/ReserveTransferCommandGuard';
import { SqliteReserveLaneTransferJournal } from '@/main/modules/reserve-lane-transfer/infra/SqliteReserveLaneTransferJournal';
import { SqliteSessionRepository } from '@/main/modules/session/infra/SqliteSessionRepository';
import { SqliteShotTable } from '@/main/modules/session/infra/SqliteShotTable';
import { mirroredLaneIdentity } from '@/main/modules/settings/application/MirroredSettings';
import { AppSettingsStore } from '@/main/modules/settings/infra/AppSettingsStore';
import { LocalStorageAdapter } from '@/main/modules/settings/infra/LocalStorageAdapter';
import { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import { DataConversionService } from '@/main/modules/target/infra/DataConversionService';
import { CommandBus, CommandLoggingMiddleware, QueryBus, QueryLoggingMiddleware } from '@/main/shared-infra/cqrs';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import { getLogger } from '@/main/shared-infra/logging';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';

import type { LaneApplicationPaths } from './LaneApplicationPaths';
import { laneIpcAccess } from './laneIpcAccess';

/** Constructs storage, buses, repositories, hardware managers and printing infrastructure. */
export function createCoreServices(
  mainWindow: BrowserWindow,
  { userDataPath, preloadPath, rendererDirectory }: LaneApplicationPaths,
) {
  const logger = getLogger();
  const storage = new LocalStorageAdapter({ name: 'saika-lane' });
  const settingsStore = new AppSettingsStore({
    filePath: join(userDataPath, 'settings.json'),
    storage,
  });
  // AppSettingsStore keeps these mirrors in step with settings.json; reading the identity does not read the file.
  const laneIdentity = mirroredLaneIdentity(storage);
  const competitionShootOffControl = new LocalCompetitionShootOffControl(storage);
  settingsStore.initialize();

  const eventBus = new TypedEventBus();
  const membership = new DirectorMembership(storage, eventBus);
  const database = createSqliteDb(join(userDataPath, 'saika-lane.db'));
  const sessionContextCache = new SessionContextCache(eventBus);
  const qualificationRecoveryAdjudications = new SqliteQualificationRecoveryAdjudicationRepository(
    database,
    new SqliteShotTable(database),
  );
  const sessionRepository = new SqliteSessionRepository(database, qualificationRecoveryAdjudications);
  const connectionRepository = new ConnectionRepositoryImpl(storage);
  const competitionRepository = new CompetitionRepositoryImpl(storage);
  const competitionTypes = new CompetitionTypeRegistry(ALL_COMPETITION_TYPES);

  // The session an assignment is made in decides whether it registers that session's original entrant.
  const laneAssignments = new LaneAssignments(new StoredLaneAssignment(storage), async (competitionId) => {
    const competition = await competitionRepository.findById(competitionId);
    const session = competition && (await sessionRepository.findById(competition.sessionId));
    return (
      session && {
        id: session.id,
        startedAt: session.startedAt,
        empty: session.allShots.length === 0 && !session.finishedAt,
      }
    );
  });

  const printWindowService = new PrintWindowService(
    preloadPath,
    rendererDirectory,
    () => settingsStore.getAll().printing,
  );
  const adapterRegistry = new AdapterRegistry();
  const usbManager = new USBConnectionManager({
    adapters: adapterRegistry,
    dataConverter: new DataConversionService(adapterRegistry),
  });
  usbManager.on('error', ({ error, recoverable }) => {
    logger.error('[USBConnectionManager] Error', 'usb', { error: error.stack, recoverable });
  });

  const commandBus = new CommandBus();
  const queryBus = new QueryBus();
  const ipcRouter = new IpcRouter(laneIpcAccess(mainWindow, printWindowService));
  const reserveTransferJournal = new SqliteReserveLaneTransferJournal(database);
  commandBus.use(new ReserveTransferCommandGuard(() => reserveTransferJournal.pending()));
  commandBus.use(new CommandLoggingMiddleware());
  queryBus.use(new QueryLoggingMiddleware());

  return {
    storage,
    settingsStore,
    laneIdentity,
    competitionShootOffControl,
    eventBus,
    membership,
    database,
    sessionContextCache,
    qualificationRecoveryAdjudications,
    sessionRepository,
    connectionRepository,
    competitionRepository,
    competitionTypes,
    laneAssignments,
    printWindowService,
    adapterRegistry,
    usbManager,
    commandBus,
    queryBus,
    ipcRouter,
    reserveTransferJournal,
  };
}

export type CoreServices = ReturnType<typeof createCoreServices>;
