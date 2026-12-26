// SPDX-License-Identifier: Apache-2.0
import type {
  LaneMqttWorkflowServices,
  LaneSignalServices,
  QualificationRecoveryServices,
} from '@/main/composition/ServiceRegistry';
import type { CompetitionTypeRegistry } from '@/main/modules/competition/domain/CompetitionTypeRegistry';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import type { ICompetitionShootOffControl, ICompetitionShootOffShotOutbox } from '@/main/modules/competition-shoot-off';
import type { LaneAssignments } from '@/main/modules/lane-assignment';
import type { ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { ITimedTargetControl } from '@/main/modules/timed-target';
import type { TimingProfileService } from '@/main/modules/timing-profiles';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import type { IMqttClientService } from '../domain/IMqttClientService';

import { CompetitionShootOffShotPublisher } from './CompetitionShootOffShotPublisher';
import { CompetitionShotPublisher } from './CompetitionShotPublisher';
import { EstComplaintSignalPublisher } from './EstComplaintSignalPublisher';
import { HardwareStatePublisher } from './HardwareStatePublisher';
import { LaneAssignmentPublisher } from './LaneAssignmentPublisher';
import { LaneCompetitionStatePublisher } from './LaneCompetitionStatePublisher';
import { LaneSafetyStatePublisher } from './LaneSafetyStatePublisher';
import { LaneScorePublisher } from './LaneScorePublisher';
import { QualificationMalfunctionSignalPublisher } from './QualificationMalfunctionSignalPublisher';
import { QualificationRecoveryShotPublisher } from './QualificationRecoveryShotPublisher';
import { QualificationRecoveryStatePublisher } from './QualificationRecoveryStatePublisher';
import { RangeOfficerRequestPublisher } from './RangeOfficerRequestPublisher';
import { RawShotPublisher } from './RawShotPublisher';
import { laneRetainedTopics } from './RetainedTopic';
import { RetainPublisher } from './RetainPublisher';
import { ShotObservationEvidencePublisher } from './ShotObservationEvidencePublisher';
import { TimedTargetStatePublisher } from './TimedTargetStatePublisher';

export interface MqttPublisherDeps {
  mqttClient: IMqttClientService;
  appVersion: string;
  eventBus: IEventBus;
  laneIdentity: LaneIdentity;
  laneAssignments: LaneAssignments;
  competitionRepository: ICompetitionRepository;
  competitionTypes: CompetitionTypeRegistry;
  sessionRepository: ISessionRepository;
  competitionInterruptionControl: ICompetitionInterruptionControl;
  competitionShootOffControl: ICompetitionShootOffControl;
  competitionShootOffShotOutbox: ICompetitionShootOffShotOutbox;
  qualificationRecovery: QualificationRecoveryServices;
  safetyStopControl: ILaneSafetyStopControl;
  timedTargetControl: ITimedTargetControl;
  timingProfileService: TimingProfileService;
  laneSignals: LaneSignalServices;
  mqttWorkflows: LaneMqttWorkflowServices;
  isReady: () => boolean;
}

/** Constructs every MQTT publisher and the retained-topic replay coordinator in required subscription order. */
export function createMqttPublishers(deps: MqttPublisherDeps) {
  const {
    mqttClient,
    appVersion,
    eventBus,
    laneIdentity,
    laneAssignments,
    competitionRepository,
    competitionTypes,
    sessionRepository,
    competitionInterruptionControl,
    competitionShootOffControl,
    competitionShootOffShotOutbox,
    qualificationRecovery,
    safetyStopControl,
    timedTargetControl,
    timingProfileService,
    laneSignals,
    mqttWorkflows,
    isReady,
  } = deps;

  const rulePacks = competitionTypes
    .getAll()
    .flatMap((definition) => (definition.rulePackIdentity ? [definition.rulePackIdentity] : []));

  const hardwarePublisher = new HardwareStatePublisher(mqttClient, eventBus, laneIdentity, appVersion, () => ({
    timingEvidence: timingProfileService.evidenceReport(),
    competitionProtocolVersions: [1],
    rulePacks,
    timedTargetPolicy: {
      enforcementMode: timedTargetControl.enforcementMode,
      ...(timedTargetControl.timingSettings ? { shotTiming: timedTargetControl.timingSettings } : {}),
    },
    targetIntegration: {
      schemaVersion: 1,
      timedTarget: {
        actuation: 'NOT_INTEGRATED',
        feedback: 'NOT_INTEGRATED',
      },
    },
  }));
  timingProfileService.subscribe(() => hardwarePublisher.publishState());

  // Shoot-off and recovery publishers must subscribe to ShotRecorded before CompetitionShotPublisher
  // so their durable outboxes claim shots synchronously before the normal shot publisher runs.
  new CompetitionShootOffShotPublisher(
    mqttClient,
    eventBus,
    laneIdentity,
    competitionShootOffControl,
    competitionShootOffShotOutbox,
  );
  new QualificationRecoveryShotPublisher(
    mqttClient,
    eventBus,
    laneIdentity,
    qualificationRecovery.control,
    qualificationRecovery.shotOutbox,
  );
  new RawShotPublisher(mqttClient, eventBus, laneIdentity);
  new ShotObservationEvidencePublisher(mqttClient, eventBus, laneIdentity, mqttWorkflows.shotObservationEvidenceOutbox);

  const competitionStatePublisher = new LaneCompetitionStatePublisher(
    mqttClient,
    eventBus,
    laneIdentity,
    competitionRepository,
    (competitionId) => competitionInterruptionControl.get(competitionId),
    isReady,
  );
  const scorePublisher = new LaneScorePublisher(
    mqttClient,
    eventBus,
    laneIdentity,
    competitionRepository,
    sessionRepository,
    laneAssignments,
    isReady,
  );
  const shotOwnedElsewhere = (shotId: string): boolean =>
    competitionShootOffShotOutbox.hasShot(shotId) || qualificationRecovery.shotOutbox.hasShot(shotId);
  new CompetitionShotPublisher(
    mqttClient,
    eventBus,
    laneIdentity,
    competitionRepository,
    sessionRepository,
    shotOwnedElsewhere,
  );

  const assignmentPublisher = new LaneAssignmentPublisher(mqttClient, laneAssignments, laneIdentity);
  laneAssignments.publishWith(assignmentPublisher);
  eventBus.on('MqttConnected', (event) => {
    if (isReady() && !event.error) mqttWorkflows.malfunctionFiring.restore();
  });

  const safetyStatePublisher = new LaneSafetyStatePublisher(mqttClient, eventBus, laneIdentity, safetyStopControl);
  const rangeOfficerRequestPublisher = new RangeOfficerRequestPublisher(
    mqttClient,
    laneIdentity,
    laneSignals.rangeOfficerRequests,
  );
  const qualificationMalfunctionSignalPublisher = new QualificationMalfunctionSignalPublisher(
    mqttClient,
    laneIdentity,
    laneSignals.qualificationMalfunction,
  );
  const estComplaintSignalPublisher = new EstComplaintSignalPublisher(
    mqttClient,
    laneIdentity,
    laneSignals.estComplaint,
  );
  const timedTargetStatePublisher = new TimedTargetStatePublisher(
    mqttClient,
    eventBus,
    laneIdentity,
    timedTargetControl,
  );
  const qualificationRecoveryStatePublisher = new QualificationRecoveryStatePublisher(
    mqttClient,
    eventBus,
    laneIdentity,
    qualificationRecovery.control,
  );

  const retainedTopics = laneRetainedTopics({
    safetyState: safetyStatePublisher,
    rangeOfficerRequest: rangeOfficerRequestPublisher,
    qualificationMalfunctionSignal: qualificationMalfunctionSignalPublisher,
    estComplaintSignal: estComplaintSignalPublisher,
    competitionState: competitionStatePublisher,
    score: scorePublisher,
    assignment: assignmentPublisher,
    timedTargetState: timedTargetStatePublisher,
    qualificationRecoveryState: qualificationRecoveryStatePublisher,
  });

  const retainPublisher = new RetainPublisher({
    mqttClient,
    laneIdentity,
    competitionRepository,
    sessionRepository,
    hardwarePublisher,
    retainedTopics,
    competitionStatePublisher,
    laneAssignments,
    shotOwnedElsewhere,
    canPublishCompetition: isReady,
  });

  return {
    hardwarePublisher,
    competitionStatePublisher,
    scorePublisher,
    safetyStatePublisher,
    rangeOfficerRequestPublisher,
    qualificationMalfunctionSignalPublisher,
    estComplaintSignalPublisher,
    qualificationRecoveryStatePublisher,
    retainedTopics,
    retainPublisher,
  };
}

export type MqttPublishers = ReturnType<typeof createMqttPublishers>;
