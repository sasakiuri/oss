// SPDX-License-Identifier: Apache-2.0
/** The services composition builds once; each module receives only the entries it lists in its deps. */

import type Database from 'better-sqlite3';
import type { BrowserWindow } from 'electron';

import type { CompetitionTypeRegistry } from '@/main/modules/competition/domain/CompetitionTypeRegistry';
import type {
  ICompetitionCatalog,
  ICompetitionRepository,
} from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import type { ICompetitionShootOffControl, ICompetitionShootOffShotOutbox } from '@/main/modules/competition-shoot-off';
import type { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import type { IUSBConnectionManager } from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { SessionContextCache } from '@/main/modules/connection/infra/SessionContextCache';
import type { EstComplaintSignalService, IEstComplaintSignalContextSource } from '@/main/modules/est-complaint-signal';
import type { DirectorMembership, LaneAssignments } from '@/main/modules/lane-assignment';
import type { MalfunctionFiringService } from '@/main/modules/malfunction-firing';
import type {
  IQualificationMalfunctionSignalContextSource,
  QualificationMalfunctionSignalService,
} from '@/main/modules/qualification-malfunction-signal';
import type {
  IQualificationRecoveryAdjudicationControl,
  IQualificationRecoveryControl,
  IQualificationRecoverySettlementControl,
  IQualificationRecoveryShotOutbox,
} from '@/main/modules/qualification-recovery';
import type { RangeOfficerRequestService } from '@/main/modules/range-officer-request';
import type { PrintWindowService } from '@/main/modules/report/infra/PrintWindowService';
import type { IReserveLaneTransferControl } from '@/main/modules/reserve-lane-transfer/domain/ReserveLaneTransfer';
import type { ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { IAppSettingsStore } from '@/main/modules/settings/application/IAppSettingsStore';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { IShotObservationEvidenceOutbox } from '@/main/modules/shot-observation/domain/IShotObservationEvidenceOutbox';
import type { IShotObservationRepository } from '@/main/modules/shot-observation/domain/IShotObservationRepository';
import type { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import type { ITimedTargetControl } from '@/main/modules/timed-target';
import type { TimingProfileService } from '@/main/modules/timing-profiles';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { ShotRecordedEvent } from '@/main/shared-infra/events/coreEvents';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';
import type { ActiveRunStartup } from '@/main/startup/restoreActiveRun';

/** Qualification recovery controls and shot outbox wired into the MQTT module. */
export interface QualificationRecoveryServices {
  readonly control: IQualificationRecoveryControl;
  readonly adjudication: IQualificationRecoveryAdjudicationControl;
  readonly settlement: IQualificationRecoverySettlementControl;
  readonly shotOutbox: IQualificationRecoveryShotOutbox;
}

/** Lane-owned signal stores and context capture sources served over MQTT and IPC. */
export interface LaneSignalServices {
  readonly rangeOfficerRequests: RangeOfficerRequestService;
  readonly qualificationMalfunction: QualificationMalfunctionSignalService;
  readonly qualificationMalfunctionContext: IQualificationMalfunctionSignalContextSource;
  readonly estComplaint: EstComplaintSignalService;
  readonly estComplaintContext: IEstComplaintSignalContextSource;
}

/** Independent MQTT-facing workflow services and evidence outbox. */
export interface LaneMqttWorkflowServices {
  readonly reserveTransfer: IReserveLaneTransferControl;
  readonly malfunctionFiring: MalfunctionFiringService;
  readonly shotObservationEvidenceOutbox: IShotObservationEvidenceOutbox;
}

/** Flat record of all injectable services */
export interface ServiceRegistry {
  database: Database.Database;
  commandBus: CommandBus;
  queryBus: QueryBus;
  eventBus: IEventBus;
  ipcRouter: IpcRouter;
  storage: ILocalStorage;
  membership: DirectorMembership;
  /** The athlete Director assigned to this Lane; the MQTT module registers its retained publication. */
  laneAssignments: LaneAssignments;
  sessionContextCache: SessionContextCache;
  startup: ActiveRunStartup;
  settingsStore: IAppSettingsStore;
  /** This Lane's saved ID, alias and number, read without reading settings.json. */
  laneIdentity: LaneIdentity;
  usbManager: IUSBConnectionManager;
  sessionRepository: ISessionRepository;
  connectionRepository: IConnectionRepository;
  competitionRepository: ICompetitionRepository;
  /** The competition store's read-only enumeration; the same instance as competitionRepository. */
  competitionCatalog: ICompetitionCatalog;
  /** The competition types this Lane can run. */
  competitionTypes: CompetitionTypeRegistry;
  /** Advances the competition series for a recorded shot; awaited by the shot recording command. */
  applyShotProgress: (event: ShotRecordedEvent) => Promise<void>;
  printWindowService: PrintWindowService;
  adapterRegistry: AdapterRegistry;
  timerService: ICompetitionTimer;
  competitionInterruptionControl: ICompetitionInterruptionControl;
  competitionShootOffControl: ICompetitionShootOffControl;
  qualificationRecovery: QualificationRecoveryServices;
  safetyStopControl: ILaneSafetyStopControl;
  laneSignals: LaneSignalServices;
  mqttWorkflows: LaneMqttWorkflowServices;
  timedTargetControl: ITimedTargetControl;
  competitionShootOffShotOutbox: ICompetitionShootOffShotOutbox;
  /** Target observations and their routing outcomes, shared by shot ingestion and shot history. */
  shotObservationRepository: IShotObservationRepository;
  timingProfileService: TimingProfileService;
  mainWindow: BrowserWindow;
  userDataPath: string;
  /** Whether the session module serves shotInjectionContract (unpackaged builds only). */
  shotInjection: boolean;
}
