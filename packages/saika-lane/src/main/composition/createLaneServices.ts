// SPDX-License-Identifier: MIT
import { join } from 'path';

import { BrowserWindow } from 'electron';

import {
  commandPauseModeFromEnvironment,
  TimedTargetCommandPause,
} from '@/main/modules/command-observations/application/TimedTargetCommandPause';
import { SqliteCommandObservationRepository } from '@/main/modules/command-observations/infra/SqliteCommandObservationRepository';
import { StartCompetitionToken } from '@/main/modules/competition';
import { createShotRecordedHandler } from '@/main/modules/competition/application/CompetitionEventHandlers';
import { CompetitionTypeRegistry } from '@/main/modules/competition/domain/CompetitionTypeRegistry';
import { ALL_COMPETITION_TYPES } from '@/main/modules/competition/domain/competitionTypes';
import { CompetitionRepositoryImpl } from '@/main/modules/competition/infra/CompetitionRepositoryImpl';
import { LaneTimerService } from '@/main/modules/competition/infra/LaneTimerService';
import { CompetitionInterruptionService } from '@/main/modules/competition-interruption';
import { LocalCompetitionInterruptionRepository } from '@/main/modules/competition-interruption/infra/LocalCompetitionInterruptionRepository';
import { LocalCompetitionShootOffControl } from '@/main/modules/competition-shoot-off/infra/LocalCompetitionShootOffControl';
import { SqliteCompetitionShootOffShotOutbox } from '@/main/modules/competition-shoot-off/infra/SqliteCompetitionShootOffShotOutbox';
import { ConnectionRepositoryImpl } from '@/main/modules/connection/infra/ConnectionRepositoryImpl';
import { SessionContextCache } from '@/main/modules/connection/infra/SessionContextCache';
import { USBConnectionManager } from '@/main/modules/connection/infra/usb/USBConnectionManager';
import { EstComplaintSignalService, LaneEstComplaintContextSource } from '@/main/modules/est-complaint-signal';
import { SqliteEstComplaintSignalRepository } from '@/main/modules/est-complaint-signal/infra/SqliteEstComplaintSignalRepository';
import { DirectorMembership, LaneAssignments } from '@/main/modules/lane-assignment';
import { StoredLaneAssignment } from '@/main/modules/lane-assignment/infra/StoredLaneAssignment';
import {
  AssignedFinalRecoveryFiringContextSource,
  AssignedMalfunctionFiringContextSource,
  MalfunctionFiringService,
} from '@/main/modules/malfunction-firing';
import { SqliteMalfunctionFiringRepository } from '@/main/modules/malfunction-firing/infra/SqliteMalfunctionFiringRepository';
import {
  LaneQualificationMalfunctionContextSource,
  QualificationMalfunctionSignalService,
} from '@/main/modules/qualification-malfunction-signal';
import { SqliteQualificationMalfunctionSignalRepository } from '@/main/modules/qualification-malfunction-signal/infra/SqliteQualificationMalfunctionSignalRepository';
import {
  QualificationRecoveryAdjudicationService,
  QualificationRecoveryService,
  QualificationRecoverySettlementService,
} from '@/main/modules/qualification-recovery';
import { SqliteQualificationRecoveryAdjudicationRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryAdjudicationRepository';
import { SqliteQualificationRecoveryRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryRepository';
import { SqliteQualificationRecoverySettlementRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoverySettlementRepository';
import { SqliteQualificationRecoveryShotOutbox } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryShotOutbox';
import { RangeOfficerRequestService } from '@/main/modules/range-officer-request';
import { SqliteRangeOfficerRequestRepository } from '@/main/modules/range-officer-request/infra/SqliteRangeOfficerRequestRepository';
import { PrintWindowService } from '@/main/modules/report/infra/PrintWindowService';
import { ReserveLaneTransferService } from '@/main/modules/reserve-lane-transfer/application/ReserveLaneTransferService';
import { ReserveTransferCommandGuard } from '@/main/modules/reserve-lane-transfer/infra/ReserveTransferCommandGuard';
import { SqliteReserveLaneTransferJournal } from '@/main/modules/reserve-lane-transfer/infra/SqliteReserveLaneTransferJournal';
import { StoredReserveLaneTransferState } from '@/main/modules/reserve-lane-transfer/infra/StoredReserveLaneTransferState';
import { LaneSafetyStopService } from '@/main/modules/safety-stop';
import { CompetitionSafetyTimerFreezer } from '@/main/modules/safety-stop/infra/CompetitionSafetyTimerFreezer';
import { SqliteLaneSafetyStopRepository } from '@/main/modules/safety-stop/infra/SqliteLaneSafetyStopRepository';
import { SqliteSessionRepository } from '@/main/modules/session/infra/SqliteSessionRepository';
import { SqliteShotTable } from '@/main/modules/session/infra/SqliteShotTable';
import {
  mirroredLaneIdentity,
  readMirroredConnectionSettings,
} from '@/main/modules/settings/application/MirroredSettings';
import { AppSettingsStore } from '@/main/modules/settings/infra/AppSettingsStore';
import { LocalStorageAdapter } from '@/main/modules/settings/infra/LocalStorageAdapter';
import { SqliteShotObservationEvidenceOutbox } from '@/main/modules/shot-observation/infra/SqliteShotObservationEvidenceOutbox';
import { SqliteShotObservationRepository } from '@/main/modules/shot-observation/infra/SqliteShotObservationRepository';
import { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import { DataConversionService } from '@/main/modules/target/infra/DataConversionService';
import {
  BoundedShotTimingPolicy,
  timedTargetEnforcementModeFromEnvironment,
  TimedTargetSequenceService,
} from '@/main/modules/timed-target';
import { SqliteTimedTargetSequenceRepository } from '@/main/modules/timed-target/infra/SqliteTimedTargetSequenceRepository';
import { TimingProfileService } from '@/main/modules/timing-profiles';
import { StoredTimingProfiles } from '@/main/modules/timing-profiles/infra/StoredTimingProfiles';
import { CommandBus, CommandLoggingMiddleware, QueryBus, QueryLoggingMiddleware } from '@/main/shared-infra/cqrs';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import { getLogger } from '@/main/shared-infra/logging';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';
import { ActiveRunStartup } from '@/main/startup/restoreActiveRun';

import type { ServiceRegistry } from './ServiceRegistry';

export interface LaneApplicationPaths {
  userDataPath: string;
  preloadPath: string;
  rendererDirectory: string;
  /** Whether the renderer may record shots without a target (unpackaged builds: development and E2E). */
  shotInjection: boolean;
}

/** Constructs services; module registration and window behavior are owned by createLaneApp. */
export function createLaneServices(
  mainWindow: BrowserWindow,
  { userDataPath, preloadPath, rendererDirectory, shotInjection }: LaneApplicationPaths,
) {
  const logger = getLogger();
  // 1. Create infrastructure components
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
  const db = createSqliteDb(join(userDataPath, 'saika-lane.db'));
  const sessionContextCache = new SessionContextCache(eventBus);
  const qualificationRecoveryAdjudications = new SqliteQualificationRecoveryAdjudicationRepository(
    db,
    new SqliteShotTable(db),
  );
  const sessionRepository = new SqliteSessionRepository(db, qualificationRecoveryAdjudications);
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
  const usbConnectionManager = new USBConnectionManager({
    adapters: adapterRegistry,
    dataConverter: new DataConversionService(adapterRegistry),
  });

  usbConnectionManager.on('error', ({ error, recoverable }) => {
    logger.error('[USBConnectionManager] Error', 'usb', { error: error.stack, recoverable });
  });

  // 2. Create application layer
  const commandBus = new CommandBus();
  const queryBus = new QueryBus();
  const ipcRouter = new IpcRouter();
  const reserveTransferJournal = new SqliteReserveLaneTransferJournal(db);
  commandBus.use(new ReserveTransferCommandGuard(() => reserveTransferJournal.pending()));

  // Add middleware
  commandBus.use(new CommandLoggingMiddleware());
  queryBus.use(new QueryLoggingMiddleware());

  // 3. Load modules (registers all command/query handlers)
  // The timer permit reads startup and the safety latch only when a timer runs, after both exist.
  const timerService = new LaneTimerService(
    competitionRepository,
    eventBus,
    storage,
    (): boolean => startup.timingReady() && !safetyStopControl.isStopped() && !reserveTransferJournal.pending(),
  );
  const competitionInterruptionRepository = new LocalCompetitionInterruptionRepository(storage);
  const competitionInterruptionControl = new CompetitionInterruptionService(
    competitionInterruptionRepository,
    competitionRepository,
    timerService,
    commandBus,
    eventBus,
    sessionRepository,
  );
  const safetyStopControl = new LaneSafetyStopService(
    new SqliteLaneSafetyStopRepository(db),
    new CompetitionSafetyTimerFreezer(competitionRepository, timerService),
    eventBus,
    () => !reserveTransferJournal.pending(),
  );
  const timingProfileService = new TimingProfileService(new StoredTimingProfiles(storage), {
    // AppSettingsStore maintains this snapshot; assessment must not trigger settings-file writes.
    connection: () => readMirroredConnectionSettings(storage),
    hasActiveCompetition: async () => !!(await competitionRepository.findActive()),
  });
  const timedTargetSequenceRepository = new SqliteTimedTargetSequenceRepository(db);
  const timedTargetControl = new TimedTargetSequenceService(
    timedTargetSequenceRepository,
    {
      publish: (state) => {
        eventBus.emit({
          type: 'TimedTargetSequenceChanged',
          timestamp: Date.now(),
          aggregateId: state.competitionId,
          state,
        });
      },
    },
    timedTargetEnforcementModeFromEnvironment(process.env),
    undefined,
    new TimedTargetCommandPause(
      new SqliteCommandObservationRepository(db),
      commandPauseModeFromEnvironment(process.env),
    ),
    new BoundedShotTimingPolicy(() => timingProfileService.effectiveSettings()),
  );
  const qualificationRecoveryRepository = new SqliteQualificationRecoveryRepository(db);
  const qualificationRecoveryControl = new QualificationRecoveryService(
    qualificationRecoveryRepository,
    competitionRepository,
    competitionInterruptionControl,
    timedTargetControl,
    eventBus,
  );
  const qualificationRecoveryShotOutbox = new SqliteQualificationRecoveryShotOutbox(db);
  const qualificationRecoveryAdjudicationControl = new QualificationRecoveryAdjudicationService(
    qualificationRecoveryControl,
    qualificationRecoveryShotOutbox,
    qualificationRecoveryAdjudications,
    sessionRepository,
    competitionRepository,
    competitionInterruptionControl,
    eventBus,
  );
  const qualificationRecoverySettlementControl = new QualificationRecoverySettlementService(
    new SqliteQualificationRecoverySettlementRepository(db),
    sessionRepository,
    competitionRepository,
    competitionInterruptionControl,
    qualificationRecoveryControl,
    eventBus,
  );

  // Outboxes the MQTT module drains; their rows are written by the features that record the shots.
  const competitionShootOffShotOutbox = new SqliteCompetitionShootOffShotOutbox(db);
  const shotObservationEvidenceOutbox = new SqliteShotObservationEvidenceOutbox(db);
  const shotObservationRepository = new SqliteShotObservationRepository(db);

  // Lane-owned signals keep their state in SQLite; the MQTT module publishes them and serves their IPC.
  const rangeOfficerRequestService = new RangeOfficerRequestService(new SqliteRangeOfficerRequestRepository(db));
  const qualificationMalfunctionSignalService = new QualificationMalfunctionSignalService(
    new SqliteQualificationMalfunctionSignalRepository(db),
  );
  const estComplaintSignalService = new EstComplaintSignalService(new SqliteEstComplaintSignalRepository(db));
  // The signals and the firing workflows read the athlete assigned to this Lane from the assignment module.
  const qualificationMalfunctionContextSource = new LaneQualificationMalfunctionContextSource(
    competitionRepository,
    sessionRepository,
    laneAssignments,
    timedTargetControl,
  );
  const estComplaintContextSource = new LaneEstComplaintContextSource(
    competitionRepository,
    sessionRepository,
    laneAssignments,
    timedTargetControl,
  );
  const mayFire = () => !safetyStopControl.isStopped();
  const finalRecoveryFiringContext = new AssignedFinalRecoveryFiringContextSource(
    competitionRepository,
    laneAssignments,
    mayFire,
  );
  const malfunctionFiringContext = new AssignedMalfunctionFiringContextSource(
    competitionRepository,
    laneAssignments,
    mayFire,
  );
  const malfunctionFiringControl = new MalfunctionFiringService(
    new SqliteMalfunctionFiringRepository(db),
    {
      prepare: (request) =>
        request.workflow === 'FINAL_RECOVERY'
          ? finalRecoveryFiringContext.prepare(request)
          : malfunctionFiringContext.prepare(request),
    },
    timedTargetControl,
    eventBus,
    undefined,
    (runId) =>
      timedTargetSequenceRepository.findBySequenceId(runId)?.acceptedShots.map((shot) => shot.observationId) ?? [],
  );
  const reserveTransferControl = new ReserveLaneTransferService(
    reserveTransferJournal,
    new StoredReserveLaneTransferState(
      competitionRepository,
      sessionRepository,
      {
        read: (competitionId) => laneAssignments.current(competitionId),
        restore: (competitionId, json) => laneAssignments.restore(competitionId, json),
      },
      safetyStopControl,
      competitionInterruptionControl,
      eventBus,
    ),
    laneIdentity,
  );

  const startup = new ActiveRunStartup({
    setAsideActiveRun: () => competitionRepository.clearActivePointer(),
    competitions: competitionRepository,
    sessions: sessionRepository,
    membership,
    timer: timerService,
    safetyCompetitionId: () => safetyStopControl.getState()?.timerSnapshot?.competitionId ?? null,
    interruptions: competitionInterruptionControl,
    safetyStopped: () => safetyStopControl.isStopped(),
    transferPending: () => reserveTransferJournal.pending(),
    context: sessionContextCache,
    createCompetition: () =>
      commandBus.execute(StartCompetitionToken, {
        competitionTypeId: settingsStore.getUserPreferences().competitionTypeId || 'BR60S',
      }),
    stopIndependentWorkflows: () => timedTargetControl.dispose(),
    restoreIndependentWorkflows: () => {
      timedTargetControl.restore();
      qualificationRecoveryControl.restoreActive();
    },
  });
  const registry = {
    database: db,
    commandBus,
    queryBus,
    eventBus,
    ipcRouter,
    storage,
    membership,
    laneAssignments,
    sessionContextCache,
    startup,
    settingsStore,
    laneIdentity,
    usbManager: usbConnectionManager,
    sessionRepository,
    connectionRepository,
    competitionRepository,
    competitionCatalog: competitionRepository,
    competitionTypes,
    applyShotProgress: createShotRecordedHandler({ competitionRepository, eventBus }),
    printWindowService,
    adapterRegistry,
    timerService,
    competitionInterruptionControl,
    competitionShootOffControl,
    qualificationRecoveryControl,
    qualificationRecoveryAdjudicationControl,
    qualificationRecoverySettlementControl,
    safetyStopControl,
    reserveTransferControl,
    malfunctionFiringControl,
    rangeOfficerRequestService,
    qualificationMalfunctionSignalService,
    qualificationMalfunctionContextSource,
    estComplaintSignalService,
    estComplaintContextSource,
    timedTargetControl,
    qualificationRecoveryShotOutbox,
    competitionShootOffShotOutbox,
    shotObservationEvidenceOutbox,
    shotObservationRepository,
    timingProfileService,
    mainWindow,
    userDataPath,
    shotInjection,
  } satisfies ServiceRegistry;
  return { registry };
}
