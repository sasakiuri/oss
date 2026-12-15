// SPDX-License-Identifier: MIT
import { RetireFinalistTransportToken } from '@/main/modules/final-control';
import { ExecuteFinalScriptStepToken, FinalCompetitionTypeToken } from '@/main/modules/final-operations';
import { FinalFiringContextToken, FinalFiringTransportToken } from '@/main/modules/final-recovery-firing';
import {
  ApplyQualificationRecoverySettlementTransportToken,
  ApplyQualificationRecoveryTransportToken,
  CancelQualificationRecoveryTransportToken,
  LaneInterruptionCommandToken,
  RangeInterruptionCommandToken,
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

import type { CompetitionDefinitionPreconditions } from './CompetitionDefinitionPreconditions';
import { createFinalScriptStepPort, type FinalScriptStepPortDependencies } from './createFinalScriptStepPort';
import type { DirectorMqttService } from './DirectorMqttService';
import { executeFinalScriptStep } from './FinalScriptStepExecutor';

interface Dependencies extends Omit<FinalScriptStepPortDependencies, 'mqttService' | 'preconditions'> {
  readonly commandBus: Pick<CommandBus, 'register'>;
  readonly queryBus: Pick<QueryBus, 'register'>;
  readonly mqttService: FinalScriptStepPortDependencies['mqttService'] &
    Pick<
      DirectorMqttService,
      | 'getFinalFiringContext'
      | 'getCompetition'
      | 'executeFinalFiring'
      | 'retireFinalist'
      | 'transferReserveLane'
      | 'pauseLaneTimer'
      | 'resumeLaneTimer'
      | 'resumeLaneMatch'
      | 'pauseRangeTimers'
      | 'resumeRangeTimers'
      | 'resumeRangeMatch'
      | 'startQualificationRecovery'
      | 'cancelQualificationRecovery'
      | 'applyQualificationRecovery'
      | 'settleQualificationRecovery'
    >;
  readonly runControl: RuntimeOperationGate['runControl'];
  readonly preconditions: CompetitionDefinitionPreconditions;
}

/**
 * Serves the MQTT commands that other modules send through the command bus: Final script steps, retirement and
 * firing, reserve Lane transfer, range interruption and Qualification recovery. Each command runs as one control operation, so a broker change
 * waits for it like for an IPC command.
 */
export function registerMqttTransportCommands({
  commandBus,
  queryBus,
  mqttService,
  runControl,
  preconditions,
  finalResultDeclarationService,
}: Dependencies): void {
  const registerControl = <Input, Output>(token: CommandToken<Input, Output>, handler: CommandHandler<Input, Output>) =>
    commandBus.register(token, (input) => runControl(() => handler(input)));

  queryBus.register(FinalFiringContextToken, async (input) => mqttService.getFinalFiringContext(input));
  queryBus.register(
    FinalCompetitionTypeToken,
    async ({ competitionId }) => mqttService.getCompetition(competitionId)?.competitionTypeId ?? null,
  );
  registerControl(FinalFiringTransportToken, (input) => mqttService.executeFinalFiring(input));
  registerControl(ExecuteFinalScriptStepToken, (input) =>
    executeFinalScriptStep(
      input,
      createFinalScriptStepPort(input, { mqttService, preconditions, finalResultDeclarationService }),
    ),
  );
  registerControl(RetireFinalistTransportToken, (input) => mqttService.retireFinalist(input));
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

  registerControl(LaneInterruptionCommandToken, async (input) => {
    const lane = { competitionId: input.competitionId, laneId: input.laneId, interruptionId: input.interruptionId };
    if (input.operation === 'PAUSE') return mqttService.pauseLaneTimer(lane);
    if (input.operation === 'MATCH_RESUME') return mqttService.resumeLaneMatch(lane);
    return mqttService.resumeLaneTimer({
      ...lane,
      authorizedRemainingSeconds: input.authorizedRemainingSeconds,
      unlimitedSightingShots: input.unlimitedSightingShots,
    });
  });
  registerControl(RangeInterruptionCommandToken, async (input) => {
    const range = { competitionId: input.competitionId, laneIds: input.laneIds, interruptionId: input.interruptionId };
    if (input.operation === 'PAUSE') return mqttService.pauseRangeTimers(range);
    if (input.operation === 'MATCH_RESUME') return mqttService.resumeRangeMatch(range);
    return mqttService.resumeRangeTimers({
      ...range,
      authorizedRemainingSeconds: input.authorizedRemainingSeconds,
      unlimitedSightingShots: input.unlimitedSightingShots,
    });
  });

  registerControl(StartQualificationRecoveryTransportToken, async (input) => {
    preconditions.assertQualificationRecoveryPosition(input);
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
    preconditions.assertQualificationRecoveryPosition(input);
    if (input.expectedRecordedShots !== input.expectedSeriesShotLimit) {
      throw new Error('KEEP_RECORDED_SERIES requires every series shot to be recorded');
    }
    const result = await mqttService.settleQualificationRecovery(input);
    return { ...result, action: 'settle-qualification-recovery' as const };
  });
}
