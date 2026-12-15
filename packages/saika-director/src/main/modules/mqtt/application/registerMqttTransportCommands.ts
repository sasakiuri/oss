// SPDX-License-Identifier: MIT
import { FinalFiringContextToken, FinalFiringTransportToken } from '@/main/modules/final-recovery-firing';
import {
  ApplyQualificationRecoverySettlementTransportToken,
  ApplyQualificationRecoveryTransportToken,
  CancelQualificationRecoveryTransportToken,
  StartQualificationRecoveryTransportToken,
} from '@/main/modules/range-interruptions';
import {
  ResumeReserveLaneToken,
  ResumeReserveMatchToken,
  TransferReserveLaneToken,
} from '@/main/modules/reserve-lane-transfers';
import type { CommandBus, CommandHandler, CommandToken } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { RuntimeOperationGate } from '@/main/shared-infra/operations/RuntimeOperationGate';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';

import { roundTypeOf } from './CompetitionStateRegistry';
import type { DirectorMqttService } from './DirectorMqttService';

interface Dependencies {
  readonly commandBus: Pick<CommandBus, 'register'>;
  readonly queryBus: Pick<QueryBus, 'register'>;
  readonly mqttService: Pick<
    DirectorMqttService,
    | 'getFinalFiringContext'
    | 'executeFinalFiring'
    | 'transferReserveLane'
    | 'resumeLaneTimer'
    | 'resumeLaneMatch'
    | 'startQualificationRecovery'
    | 'cancelQualificationRecovery'
    | 'applyQualificationRecovery'
    | 'settleQualificationRecovery'
  >;
  readonly runControl: RuntimeOperationGate['runControl'];
  readonly competitionTypeRegistry: Pick<CompetitionTypeRegistry, 'get'>;
  readonly requireCompetition: (competitionId: string) => CompetitionStatePayload;
}

/**
 * Serves the MQTT commands that other modules send through the command bus: Final firing, reserve Lane
 * transfer and Qualification recovery. Each command runs as one control operation, so a broker change
 * waits for it like for an IPC command.
 */
export function registerMqttTransportCommands({
  commandBus,
  queryBus,
  mqttService,
  runControl,
  competitionTypeRegistry,
  requireCompetition,
}: Dependencies): void {
  const registerControl = <Input, Output>(token: CommandToken<Input, Output>, handler: CommandHandler<Input, Output>) =>
    commandBus.register(token, (input) => runControl(() => handler(input)));

  queryBus.register(FinalFiringContextToken, async (input) => mqttService.getFinalFiringContext(input));
  registerControl(FinalFiringTransportToken, (input) => mqttService.executeFinalFiring(input));
  registerControl(TransferReserveLaneToken, (input) => mqttService.transferReserveLane(input));
  registerControl(ResumeReserveLaneToken, async (input) => {
    const result = await mqttService.resumeLaneTimer({
      competitionId: input.competitionId,
      laneId: input.laneId,
      interruptionId: input.transferId,
      authorizedRemainingSeconds: input.grant.remainingSeconds,
      unlimitedSightingShots: input.grant.unlimitedSightingShots,
    });
    if (!result.success) throw new Error(result.lanes[0]?.error?.message ?? 'Lane resume was not acknowledged');
  });
  registerControl(ResumeReserveMatchToken, async (input) => {
    const result = await mqttService.resumeLaneMatch({
      competitionId: input.competitionId,
      laneId: input.laneId,
      interruptionId: input.transferId,
    });
    if (!result.success) throw new Error(result.lanes[0]?.error?.message ?? 'MATCH resume was not acknowledged');
  });

  const assertQualificationRecoveryPosition = (input: {
    competitionId: string;
    stageIndex: number;
    seriesIndex: number;
    expectedMatchProgramId: string;
    expectedSeriesShotLimit: number;
  }): void => {
    const competition = requireCompetition(input.competitionId);
    const definition = competitionTypeRegistry.get(competition.competitionTypeId);
    if (roundTypeOf(competition) !== 'Qualification' || definition.config.name !== 'Qualification') {
      throw new Error('Qualification recovery requires a Qualification competition');
    }
    if (definition.timedTarget?.recovery.procedure !== 'QUALIFICATION') {
      throw new Error(`Competition type ${definition.id} has no Qualification recovery capability`);
    }
    const stage = definition.config.stages[input.stageIndex];
    const series = stage?.series[input.seriesIndex];
    if (!stage || !series || stage.type !== 'match') {
      throw new Error(`Qualification recovery position ${input.stageIndex}:${input.seriesIndex} is not configured`);
    }
    if (series.timedTargetProgramId !== input.expectedMatchProgramId) {
      throw new Error(
        `Recovery program ${input.expectedMatchProgramId} does not match ${input.stageIndex}:${input.seriesIndex}`,
      );
    }
    if (series.shots !== input.expectedSeriesShotLimit) {
      throw new Error(
        `Recovery shot limit ${input.expectedSeriesShotLimit} does not match ${input.stageIndex}:${input.seriesIndex}`,
      );
    }
  };

  registerControl(StartQualificationRecoveryTransportToken, async (input) => {
    assertQualificationRecoveryPosition(input);
    const result = await mqttService.startQualificationRecovery(input);
    return { ...result, action: 'start-qualification-recovery' as const };
  });
  registerControl(CancelQualificationRecoveryTransportToken, async (input) => {
    const result = await mqttService.cancelQualificationRecovery(input);
    return { ...result, action: 'cancel-qualification-recovery' as const };
  });
  registerControl(ApplyQualificationRecoveryTransportToken, async (input) => {
    const result = await mqttService.applyQualificationRecovery(input);
    return { ...result, action: 'apply-qualification-recovery' as const };
  });
  registerControl(ApplyQualificationRecoverySettlementTransportToken, async (input) => {
    assertQualificationRecoveryPosition(input);
    if (input.expectedRecordedShots !== input.expectedSeriesShotLimit) {
      throw new Error('KEEP_RECORDED_SERIES requires every series shot to be recorded');
    }
    const result = await mqttService.settleQualificationRecovery(input);
    return { ...result, action: 'settle-qualification-recovery' as const };
  });
}
