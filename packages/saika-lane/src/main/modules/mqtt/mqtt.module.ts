// SPDX-License-Identifier: MIT
import type { InferHandlers } from '@sasakiuri/saika-ipc';
import { app } from 'electron';

import type { ModuleDefinition } from '@/main/composition/ModuleDefinition';
import { DirectorProgression } from '@/main/modules/competition/application/DirectorProgression';
import { DirectorShootOff } from '@/main/modules/competition/application/DirectorShootOff';
import { DirectorTimedTarget } from '@/main/modules/competition/application/DirectorTimedTarget';
import { currentLaneSafetyState } from '@/main/modules/safety-stop';
import { mqttContract } from '@/shared/ipc/contracts';

import { BroadcastCommandHandler } from './application/commands/BroadcastCommandHandler';
import { CommandIdempotencyGuard } from './application/commands/CommandIdempotencyGuard';
import { LaneCommandProcessor } from './application/commands/LaneCommandProcessor';
import { LaneTier1CommandHandler } from './application/commands/LaneTier1CommandHandler';
import { PerLaneCommandHandler } from './application/commands/PerLaneCommandHandler';
import { CompetitionCueSubscriber } from './application/CompetitionCueSubscriber';
import { CompetitionShootOffShotPublisher } from './application/CompetitionShootOffShotPublisher';
import { CompetitionShotPublisher } from './application/CompetitionShotPublisher';
import { CompetitionStateSubscriber } from './application/CompetitionStateSubscriber';
import { EstComplaintSignalPublisher, toEstComplaintSignalPayload } from './application/EstComplaintSignalPublisher';
import { HardwareStatePublisher } from './application/HardwareStatePublisher';
import { LaneAssignmentPublisher } from './application/LaneAssignmentPublisher';
import { LaneCompetitionStatePublisher } from './application/LaneCompetitionStatePublisher';
import { LaneSafetyStatePublisher } from './application/LaneSafetyStatePublisher';
import { LaneScorePublisher } from './application/LaneScorePublisher';
import { MqttConnectionController } from './application/MqttConnectionController';
import {
  QualificationMalfunctionSignalPublisher,
  toQualificationMalfunctionSignalPayload,
} from './application/QualificationMalfunctionSignalPublisher';
import { QualificationRecoveryShotPublisher } from './application/QualificationRecoveryShotPublisher';
import { QualificationRecoveryStatePublisher } from './application/QualificationRecoveryStatePublisher';
import { RangeOfficerRequestPublisher, toRangeOfficerRequestPayload } from './application/RangeOfficerRequestPublisher';
import { RawShotPublisher } from './application/RawShotPublisher';
import type { RetainedTopic } from './application/RetainedTopic';
import { RetainPublisher } from './application/RetainPublisher';
import { RpcRequestHandler } from './application/RpcRequestHandler';
import { ShotObservationEvidencePublisher } from './application/ShotObservationEvidencePublisher';
import { TimedTargetStatePublisher } from './application/TimedTargetStatePublisher';
import { commandAuthorizationPolicyFromEnvironment } from './domain/CommandAuthorizationPolicy';
import { laneSignalIpcHandlers } from './infra/LaneSignalIpcHandlers';
import { MqttClientService } from './infra/MqttClientService';

type MqttDeps =
  | 'membership'
  | 'laneAssignments'
  | 'startup'
  | 'eventBus'
  | 'ipcRouter'
  | 'laneIdentity'
  | 'settingsStore'
  | 'queryBus'
  | 'commandBus'
  | 'competitionRepository'
  | 'competitionTypes'
  | 'timerService'
  | 'competitionInterruptionControl'
  | 'competitionShootOffControl'
  | 'qualificationRecoveryControl'
  | 'qualificationRecoveryAdjudicationControl'
  | 'qualificationRecoverySettlementControl'
  | 'safetyStopControl'
  | 'reserveTransferControl'
  | 'malfunctionFiringControl'
  | 'rangeOfficerRequestService'
  | 'qualificationMalfunctionSignalService'
  | 'qualificationMalfunctionContextSource'
  | 'estComplaintSignalService'
  | 'estComplaintContextSource'
  | 'timingProfileService'
  | 'timedTargetControl'
  | 'qualificationRecoveryShotOutbox'
  | 'competitionShootOffShotOutbox'
  | 'shotObservationEvidenceOutbox'
  | 'sessionRepository';

function mqttCredentialsFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): { username: string; password: string } | undefined {
  const username = environment.SAIKA_MQTT_LANE_USERNAME?.trim();
  const password = environment.SAIKA_MQTT_LANE_PASSWORD;
  if (!username && !password) return undefined;
  if (!username || !password) {
    throw new Error('MQTT credentials require both SAIKA_MQTT_LANE_USERNAME and SAIKA_MQTT_LANE_PASSWORD');
  }
  return { username, password };
}

export const mqttModule: ModuleDefinition<MqttDeps> = {
  name: 'mqtt',
  deps: [
    'membership',
    'laneAssignments',
    'startup',
    'eventBus',
    'ipcRouter',
    'laneIdentity',
    'settingsStore',
    'queryBus',
    'commandBus',
    'competitionRepository',
    'competitionTypes',
    'timerService',
    'competitionInterruptionControl',
    'competitionShootOffControl',
    'qualificationRecoveryControl',
    'qualificationRecoveryAdjudicationControl',
    'qualificationRecoverySettlementControl',
    'safetyStopControl',
    'reserveTransferControl',
    'malfunctionFiringControl',
    'rangeOfficerRequestService',
    'qualificationMalfunctionSignalService',
    'qualificationMalfunctionContextSource',
    'estComplaintSignalService',
    'estComplaintContextSource',
    'timedTargetControl',
    'qualificationRecoveryShotOutbox',
    'competitionShootOffShotOutbox',
    'shotObservationEvidenceOutbox',
    'timingProfileService',
    'sessionRepository',
  ] as const,
  register({
    membership,
    laneAssignments,
    startup,
    eventBus,
    ipcRouter,
    laneIdentity,
    settingsStore,
    queryBus,
    commandBus,
    competitionRepository,
    competitionTypes,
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
    timingProfileService,
    sessionRepository,
  }) {
    const mqttClient = new MqttClientService();
    const appVersion = app.getVersion();
    const rulePacks = competitionTypes
      .getAll()
      .flatMap((definition) => (definition.rulePackIdentity ? [definition.rulePackIdentity] : []));
    const commandAuthorization = commandAuthorizationPolicyFromEnvironment(process.env);
    const mqttCredentials = mqttCredentialsFromEnvironment(process.env);

    // Initialize publishers (they subscribe to EventBus events)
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
      qualificationRecoveryControl,
      qualificationRecoveryShotOutbox,
    );
    new RawShotPublisher(mqttClient, eventBus, laneIdentity);
    new ShotObservationEvidencePublisher(mqttClient, eventBus, laneIdentity, shotObservationEvidenceOutbox);

    // Initialize competition publishers
    const competitionStatePublisher = new LaneCompetitionStatePublisher(
      mqttClient,
      eventBus,
      laneIdentity,
      competitionRepository,
      (competitionId) => competitionInterruptionControl.get(competitionId),
      () => startup.isReady(),
    );
    const scorePublisher = new LaneScorePublisher(
      mqttClient,
      eventBus,
      laneIdentity,
      competitionRepository,
      sessionRepository,
      laneAssignments,
      () => startup.isReady(),
    );
    // Shoot-off and recovery shots are captured durably by their own publishers, which own their transport.
    const shotOwnedElsewhere = (shotId: string): boolean =>
      competitionShootOffShotOutbox.hasShot(shotId) || qualificationRecoveryShotOutbox.hasShot(shotId);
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
      if (startup.isReady() && !event.error) malfunctionFiringControl.restore();
    });
    const safetyStatePublisher = new LaneSafetyStatePublisher(mqttClient, eventBus, laneIdentity, safetyStopControl);
    const rangeOfficerRequestPublisher = new RangeOfficerRequestPublisher(
      mqttClient,
      laneIdentity,
      rangeOfficerRequestService,
    );
    const qualificationMalfunctionSignalPublisher = new QualificationMalfunctionSignalPublisher(
      mqttClient,
      laneIdentity,
      qualificationMalfunctionSignalService,
    );
    const estComplaintSignalPublisher = new EstComplaintSignalPublisher(
      mqttClient,
      laneIdentity,
      estComplaintSignalService,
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
      qualificationRecoveryControl,
    );

    // Every retained topic the connect sequence and the retained republish publish, in publication order.
    // The competition topics are also cleared in this order when the Lane leaves the competition.
    const retainedTopics: readonly RetainedTopic[] = [
      { scope: 'lane', publish: () => safetyStatePublisher.publishCurrentState() },
      { scope: 'ready', publish: () => rangeOfficerRequestPublisher.publishCurrentState() },
      { scope: 'ready', publish: () => qualificationMalfunctionSignalPublisher.publishCurrentState() },
      { scope: 'ready', publish: () => estComplaintSignalPublisher.publishCurrentState() },
      {
        scope: 'competition',
        publish: () => competitionStatePublisher.publishCurrentState(),
        clear: (competitionId, laneId) => competitionStatePublisher.clear(competitionId, laneId),
      },
      {
        scope: 'competition',
        publish: () => scorePublisher.publishCurrentScore(),
        clear: (competitionId, laneId) => scorePublisher.clear(competitionId, laneId),
      },
      {
        scope: 'assignment',
        publish: (competitionId) => assignmentPublisher.publishCurrentAssignment(competitionId),
        clear: (competitionId, laneId) => assignmentPublisher.clear(competitionId, laneId),
      },
      {
        scope: 'competition',
        publish: (competitionId) => timedTargetStatePublisher.publishCurrentState(competitionId),
        publishOnConnect: () => timedTargetStatePublisher.publishCurrentState(),
        clear: (competitionId, laneId) => timedTargetStatePublisher.clear(competitionId, laneId),
      },
      {
        scope: 'competition',
        publish: (competitionId) => qualificationRecoveryStatePublisher.publishCurrentState(competitionId),
        publishOnConnect: () => qualificationRecoveryStatePublisher.publishCurrentState(),
        clear: (competitionId, laneId) => qualificationRecoveryStatePublisher.clear(competitionId, laneId),
      },
    ];

    // Initialize retain publisher (handles reconnect republish + shot backlog replay)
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
      canPublishCompetition: () => startup.isReady(),
    });

    // Initialize RPC handler
    const rpcHandler = new RpcRequestHandler(mqttClient, laneIdentity, queryBus);

    // Initialize competition state subscriber
    const competitionStateSubscriber = new CompetitionStateSubscriber(
      mqttClient,
      commandBus,
      competitionRepository,
      undefined,
      (competitionTypeId) => competitionTypes.get(competitionTypeId),
    );
    const competitionCueSubscriber = new CompetitionCueSubscriber(mqttClient, eventBus, laneIdentity);

    // One receive boundary validates, authorizes and deduplicates every command handler's deliveries.
    const processor = new LaneCommandProcessor({
      mqttClient,
      idempotencyGuard: new CommandIdempotencyGuard(),
      commandAuthorization,
      laneIdentity,
      isReady: () => startup.isReady(),
      latches: {
        safetyStop: safetyStopControl,
        interruptions: competitionInterruptionControl,
        reserveTransfer: reserveTransferControl,
      },
    });

    const broadcastHandler = new BroadcastCommandHandler({
      mqttClient,
      processor,
      progression: new DirectorProgression({ commandBus, timerService, competitionRepository, safetyStopControl }),
      shootOff: new DirectorShootOff({
        competitionRepository,
        shootOffControl: competitionShootOffControl,
        timedTargetControl,
        safetyStopControl,
        laneIdentity,
      }),
      timedTarget: new DirectorTimedTarget({ competitionRepository, timedTargetControl, safetyStopControl }),
      competitionStatePublisher,
      scorePublisher,
      laneIdentity,
    });

    const perLaneHandler = new PerLaneCommandHandler({
      mqttClient,
      processor,
      commandBus,
      competitionRepository,
      laneAssignments,
      scorePublisher,
      competitionStatePublisher,
      interruptionControl: competitionInterruptionControl,
      laneIdentity,
      qualificationRecoveryControl,
      qualificationRecoveryStatePublisher,
      qualificationRecoveryAdjudicationControl,
      qualificationRecoverySettlementControl,
      malfunctionFiringControl,
      reserveTransferControl,
      replayTransferredSession: (competitionId) => retainPublisher.replayTransferredSession(competitionId),
    });

    const tier1Handler = new LaneTier1CommandHandler({
      mqttClient,
      processor,
      broadcastHandler,
      perLaneHandler,
      rpcHandler,
      competitionStateSubscriber,
      competitionCueSubscriber,
      retainPublisher,
      membership,
      laneIdentity,
      safetyStopControl,
      safetyStatePublisher,
      competitionShootOffControl,
      timedTargetControl,
    });

    const connection = new MqttConnectionController({
      mqttClient,
      settingsStore,
      laneIdentity,
      eventBus,
      isReady: () => startup.isReady(),
      credentials: mqttCredentials,
      hardwarePublisher,
      retainedTopics,
      tier1Handler,
      retainPublisher,
    });
    startup.afterReady(() => connection.afterReady());
    const handlers: InferHandlers<typeof mqttContract> = {
      connectMqtt: (input) => connection.connect(input),
      disconnectMqtt: () => connection.disconnect(),
      getMqttStatus: async () => connection.status(),

      getDirectorMembership: async () => membership.snapshot,

      getSafetyState: async () => currentLaneSafetyState(safetyStopControl),

      ...laneSignalIpcHandlers(
        {
          procedures: {
            get: 'getRangeOfficerRequest',
            declare: 'requestRangeOfficer',
            clear: 'clearRangeOfficerRequest',
          },
          service: rangeOfficerRequestService,
          declaration: (input) => input,
          publisher: rangeOfficerRequestPublisher,
          payload: toRangeOfficerRequestPayload,
          retainedLocally: {
            declared: '[MQTT Module] Range Officer request retained locally for retry',
            cleared: '[MQTT Module] Cleared Range Officer request retained locally for retry',
          },
        },
        laneIdentity,
      ),

      ...laneSignalIpcHandlers(
        {
          procedures: {
            get: 'getQualificationMalfunctionSignal',
            declare: 'declareQualificationMalfunction',
            clear: 'clearQualificationMalfunctionSignal',
          },
          service: qualificationMalfunctionSignalService,
          declaration: async (input) => ({
            context: await qualificationMalfunctionContextSource.capture(),
            message: input.message,
          }),
          publisher: qualificationMalfunctionSignalPublisher,
          payload: toQualificationMalfunctionSignalPayload,
          retainedLocally: {
            declared: '[MQTT Module] Qualification malfunction signal retained locally for retry',
            cleared: '[MQTT Module] Cleared qualification malfunction signal retained locally for retry',
          },
        },
        laneIdentity,
      ),

      ...laneSignalIpcHandlers(
        {
          procedures: {
            get: 'getEstComplaintSignal',
            declare: 'declareEstComplaint',
            clear: 'clearEstComplaintSignal',
          },
          service: estComplaintSignalService,
          declaration: async (input) => ({
            issue: input.issue,
            context: await estComplaintContextSource.capture(),
            message: input.message,
          }),
          publisher: estComplaintSignalPublisher,
          payload: toEstComplaintSignalPayload,
          retainedLocally: {
            declared: '[MQTT Module] EST complaint signal retained locally for retry',
            cleared: '[MQTT Module] Cleared EST complaint signal retained locally for retry',
          },
        },
        laneIdentity,
      ),
      getEstComplaintContext: () => estComplaintContextSource.capture(),

      saveMqttSettings: async (input) => {
        settingsStore.saveMqttSettings(input);
        hardwarePublisher.setRuntimeLaneAlias(null);
        hardwarePublisher.publishState();
      },

      getMqttSettings: async () => settingsStore.getMqttSettings(),
    };

    ipcRouter.register(mqttContract, handlers);
  },
};
