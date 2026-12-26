// SPDX-License-Identifier: Apache-2.0
import type { LaneMqttWorkflowServices, QualificationRecoveryServices } from '@/main/composition/ServiceRegistry';
import { DirectorProgression } from '@/main/modules/competition/application/DirectorProgression';
import { DirectorShootOff } from '@/main/modules/competition/application/DirectorShootOff';
import { DirectorTimedTarget } from '@/main/modules/competition/application/DirectorTimedTarget';
import type { CompetitionTypeRegistry } from '@/main/modules/competition/domain/CompetitionTypeRegistry';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import type { ICompetitionShootOffControl } from '@/main/modules/competition-shoot-off';
import type { DirectorMembership, LaneAssignments } from '@/main/modules/lane-assignment';
import type { ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { ITimedTargetControl } from '@/main/modules/timed-target';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import type { CommandAuthorizationPolicy } from '../domain/CommandAuthorizationPolicy';
import type { IMqttClientService } from '../domain/IMqttClientService';

import { BroadcastCommandHandler } from './commands/BroadcastCommandHandler';
import { CommandIdempotencyGuard } from './commands/CommandIdempotencyGuard';
import { LaneCommandProcessor } from './commands/LaneCommandProcessor';
import { LaneTier1CommandHandler } from './commands/LaneTier1CommandHandler';
import { PerLaneCommandHandler } from './commands/PerLaneCommandHandler';
import { CompetitionCueSubscriber } from './CompetitionCueSubscriber';
import { CompetitionStateSubscriber } from './CompetitionStateSubscriber';
import type { MqttPublishers } from './createMqttPublishers';
import { RpcRequestHandler } from './RpcRequestHandler';

export interface MqttCommandHandlerDeps {
  mqttClient: IMqttClientService;
  commandAuthorization: CommandAuthorizationPolicy;
  membership: DirectorMembership;
  laneAssignments: LaneAssignments;
  eventBus: IEventBus;
  laneIdentity: LaneIdentity;
  queryBus: QueryBus;
  commandBus: CommandBus;
  competitionRepository: ICompetitionRepository;
  competitionTypes: CompetitionTypeRegistry;
  timerService: ICompetitionTimer;
  competitionInterruptionControl: ICompetitionInterruptionControl;
  competitionShootOffControl: ICompetitionShootOffControl;
  qualificationRecovery: QualificationRecoveryServices;
  safetyStopControl: ILaneSafetyStopControl;
  timedTargetControl: ITimedTargetControl;
  mqttWorkflows: LaneMqttWorkflowServices;
  publishers: MqttPublishers;
  isReady: () => boolean;
}

/** Constructs the inbound MQTT command handlers, subscribers and RPC responder behind one receive boundary. */
export function createMqttCommandHandlers(deps: MqttCommandHandlerDeps) {
  const {
    mqttClient,
    commandAuthorization,
    membership,
    laneAssignments,
    eventBus,
    laneIdentity,
    queryBus,
    commandBus,
    competitionRepository,
    competitionTypes,
    timerService,
    competitionInterruptionControl,
    competitionShootOffControl,
    qualificationRecovery,
    safetyStopControl,
    timedTargetControl,
    mqttWorkflows,
    publishers,
    isReady,
  } = deps;

  const rpcHandler = new RpcRequestHandler(mqttClient, laneIdentity, queryBus);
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
    isReady,
    latches: {
      safetyStop: safetyStopControl,
      interruptions: competitionInterruptionControl,
      reserveTransfer: mqttWorkflows.reserveTransfer,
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
    competitionStatePublisher: publishers.competitionStatePublisher,
    scorePublisher: publishers.scorePublisher,
    laneIdentity,
  });

  const perLaneHandler = new PerLaneCommandHandler({
    mqttClient,
    processor,
    commandBus,
    competitionRepository,
    laneAssignments,
    scorePublisher: publishers.scorePublisher,
    competitionStatePublisher: publishers.competitionStatePublisher,
    interruptionControl: competitionInterruptionControl,
    laneIdentity,
    qualificationRecoveryControl: qualificationRecovery.control,
    qualificationRecoveryStatePublisher: publishers.qualificationRecoveryStatePublisher,
    qualificationRecoveryAdjudicationControl: qualificationRecovery.adjudication,
    qualificationRecoverySettlementControl: qualificationRecovery.settlement,
    malfunctionFiringControl: mqttWorkflows.malfunctionFiring,
    reserveTransferControl: mqttWorkflows.reserveTransfer,
    replayTransferredSession: (competitionId) => publishers.retainPublisher.replayTransferredSession(competitionId),
  });

  const tier1Handler = new LaneTier1CommandHandler({
    mqttClient,
    processor,
    broadcastHandler,
    perLaneHandler,
    rpcHandler,
    competitionStateSubscriber,
    competitionCueSubscriber,
    retainPublisher: publishers.retainPublisher,
    laneAssignments,
    membership,
    laneIdentity,
    safetyStopControl,
    safetyStatePublisher: publishers.safetyStatePublisher,
    competitionShootOffControl,
    timedTargetControl,
  });

  return { tier1Handler };
}
