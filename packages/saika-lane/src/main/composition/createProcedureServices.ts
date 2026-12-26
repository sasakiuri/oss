// SPDX-License-Identifier: Apache-2.0
import {
  commandPauseModeFromEnvironment,
  TimedTargetCommandPause,
} from '@/main/modules/command-observations/application/TimedTargetCommandPause';
import { SqliteCommandObservationRepository } from '@/main/modules/command-observations/infra/SqliteCommandObservationRepository';
import { StartCompetitionToken } from '@/main/modules/competition';
import { LaneTimerService } from '@/main/modules/competition/infra/LaneTimerService';
import { CompetitionInterruptionService } from '@/main/modules/competition-interruption';
import { LocalCompetitionInterruptionRepository } from '@/main/modules/competition-interruption/infra/LocalCompetitionInterruptionRepository';
import { SqliteCompetitionShootOffShotOutbox } from '@/main/modules/competition-shoot-off/infra/SqliteCompetitionShootOffShotOutbox';
import { EstComplaintSignalService, LaneEstComplaintContextSource } from '@/main/modules/est-complaint-signal';
import { SqliteEstComplaintSignalRepository } from '@/main/modules/est-complaint-signal/infra/SqliteEstComplaintSignalRepository';
import { AssignedMalfunctionFiringContextSource, MalfunctionFiringService } from '@/main/modules/malfunction-firing';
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
import { SqliteQualificationRecoveryRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryRepository';
import { SqliteQualificationRecoverySettlementRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoverySettlementRepository';
import { SqliteQualificationRecoveryShotOutbox } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryShotOutbox';
import { RangeOfficerRequestService } from '@/main/modules/range-officer-request';
import { SqliteRangeOfficerRequestRepository } from '@/main/modules/range-officer-request/infra/SqliteRangeOfficerRequestRepository';
import { ReserveLaneTransferService } from '@/main/modules/reserve-lane-transfer/application/ReserveLaneTransferService';
import { StoredReserveLaneTransferState } from '@/main/modules/reserve-lane-transfer/infra/StoredReserveLaneTransferState';
import { LaneSafetyStopService } from '@/main/modules/safety-stop';
import { CompetitionSafetyTimerFreezer } from '@/main/modules/safety-stop/infra/CompetitionSafetyTimerFreezer';
import { SqliteLaneSafetyStopRepository } from '@/main/modules/safety-stop/infra/SqliteLaneSafetyStopRepository';
import { readMirroredConnectionSettings } from '@/main/modules/settings/application/MirroredSettings';
import { SqliteShotObservationEvidenceOutbox } from '@/main/modules/shot-observation/infra/SqliteShotObservationEvidenceOutbox';
import { SqliteShotObservationRepository } from '@/main/modules/shot-observation/infra/SqliteShotObservationRepository';
import {
  BoundedShotTimingPolicy,
  timedTargetEnforcementModeFromEnvironment,
  TimedTargetSequenceService,
} from '@/main/modules/timed-target';
import { SqliteTimedTargetSequenceRepository } from '@/main/modules/timed-target/infra/SqliteTimedTargetSequenceRepository';
import { TimingProfileService } from '@/main/modules/timing-profiles';
import { StoredTimingProfiles } from '@/main/modules/timing-profiles/infra/StoredTimingProfiles';
import { ActiveRunStartup } from '@/main/startup/restoreActiveRun';

import type { CoreServices } from './createCoreServices';
import type { LaneMqttWorkflowServices, LaneSignalServices, QualificationRecoveryServices } from './ServiceRegistry';

/** Constructs timers, safety/interruption latches, timed targets, recovery workflows, signals and startup recovery. */
export function createProcedureServices(core: CoreServices) {
  const {
    database,
    storage,
    settingsStore,
    laneIdentity,
    eventBus,
    membership,
    sessionContextCache,
    qualificationRecoveryAdjudications,
    sessionRepository,
    competitionRepository,
    laneAssignments,
    commandBus,
    reserveTransferJournal,
  } = core;

  // The timer permit reads startup and the safety latch only when a timer runs, after both exist.
  const timerService = new LaneTimerService(
    competitionRepository,
    eventBus,
    storage,
    (): boolean => startup.timingReady() && !safetyStopControl.isStopped() && !reserveTransferJournal.pending(),
  );
  const competitionInterruptionControl = new CompetitionInterruptionService(
    new LocalCompetitionInterruptionRepository(storage),
    competitionRepository,
    timerService,
    commandBus,
    eventBus,
    sessionRepository,
  );
  const safetyStopControl = new LaneSafetyStopService(
    new SqliteLaneSafetyStopRepository(database),
    new CompetitionSafetyTimerFreezer(competitionRepository, timerService),
    eventBus,
    () => !reserveTransferJournal.pending(),
  );
  const timingProfileService = new TimingProfileService(new StoredTimingProfiles(storage), {
    // AppSettingsStore maintains this snapshot; assessment must not trigger settings-file writes.
    connection: () => readMirroredConnectionSettings(storage),
    hasActiveCompetition: async () => !!(await competitionRepository.findActive()),
  });
  const timedTargetSequenceRepository = new SqliteTimedTargetSequenceRepository(database);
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
      new SqliteCommandObservationRepository(database),
      commandPauseModeFromEnvironment(process.env),
    ),
    new BoundedShotTimingPolicy(() => timingProfileService.effectiveSettings()),
  );

  const qualificationRecoveryControl = new QualificationRecoveryService(
    new SqliteQualificationRecoveryRepository(database),
    competitionRepository,
    competitionInterruptionControl,
    timedTargetControl,
    eventBus,
  );
  const qualificationRecoveryShotOutbox = new SqliteQualificationRecoveryShotOutbox(database);
  const qualificationRecovery: QualificationRecoveryServices = {
    control: qualificationRecoveryControl,
    adjudication: new QualificationRecoveryAdjudicationService(
      qualificationRecoveryControl,
      qualificationRecoveryShotOutbox,
      qualificationRecoveryAdjudications,
      sessionRepository,
      competitionRepository,
      competitionInterruptionControl,
      eventBus,
    ),
    settlement: new QualificationRecoverySettlementService(
      new SqliteQualificationRecoverySettlementRepository(database),
      sessionRepository,
      competitionRepository,
      competitionInterruptionControl,
      qualificationRecoveryControl,
      eventBus,
    ),
    shotOutbox: qualificationRecoveryShotOutbox,
  };

  // Outboxes the MQTT module drains; their rows are written by the features that record the shots.
  const competitionShootOffShotOutbox = new SqliteCompetitionShootOffShotOutbox(database);
  const shotObservationRepository = new SqliteShotObservationRepository(database);

  // Lane-owned signals keep their state in SQLite; the MQTT module publishes them and serves their IPC.
  const signalSources = {
    competitions: competitionRepository,
    sessions: sessionRepository,
    assignments: laneAssignments,
    timedTargets: timedTargetControl,
    interruptions: competitionInterruptionControl,
  };
  const laneSignals: LaneSignalServices = {
    rangeOfficerRequests: new RangeOfficerRequestService(new SqliteRangeOfficerRequestRepository(database)),
    qualificationMalfunction: new QualificationMalfunctionSignalService(
      new SqliteQualificationMalfunctionSignalRepository(database),
    ),
    qualificationMalfunctionContext: new LaneQualificationMalfunctionContextSource(signalSources),
    estComplaint: new EstComplaintSignalService(new SqliteEstComplaintSignalRepository(database)),
    estComplaintContext: new LaneEstComplaintContextSource(signalSources),
  };

  const mqttWorkflows: LaneMqttWorkflowServices = {
    reserveTransfer: new ReserveLaneTransferService(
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
    ),
    malfunctionFiring: new MalfunctionFiringService(
      new SqliteMalfunctionFiringRepository(database),
      new AssignedMalfunctionFiringContextSource(
        competitionRepository,
        laneAssignments,
        () => !safetyStopControl.isStopped(),
      ),
      timedTargetControl,
      eventBus,
      undefined,
      (runId) =>
        timedTargetSequenceRepository.findBySequenceId(runId)?.acceptedShots.map((shot) => shot.observationId) ?? [],
    ),
    shotObservationEvidenceOutbox: new SqliteShotObservationEvidenceOutbox(database),
  };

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

  return {
    timerService,
    competitionInterruptionControl,
    safetyStopControl,
    timingProfileService,
    timedTargetControl,
    qualificationRecovery,
    competitionShootOffShotOutbox,
    shotObservationRepository,
    laneSignals,
    mqttWorkflows,
    startup,
  };
}
