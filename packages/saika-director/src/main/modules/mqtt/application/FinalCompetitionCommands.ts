// SPDX-License-Identifier: MIT
import type { FinalFiringContext, FinalFiringTransportInput } from '@/main/modules/final-recovery-firing';
import { CancelMalfunctionFiringCommandSchema, type MqttCommandActionOf } from '@sasakiuri/saika-protocol/commands';
import { MalfunctionFiringEvidenceSchema } from '@sasakiuri/saika-protocol/MalfunctionFiring';

import { roundTypeOf, type CompetitionStateRegistry } from './CompetitionStateRegistry';
import type { DirectorCommandPort, MqttCommand } from './DirectorCommandPort';
import type { CommandExecutionResult, ShootOffTiming } from './DirectorMqttTypes';
import { earliestTimedTargetLoadMs, lanesWithActiveTimedTarget } from './TimedTargetCommands';

type MalfunctionFiringAction = Extract<
  MqttCommandActionOf<'competition-lane'>,
  'start-malfunction-firing' | 'read-malfunction-firing' | 'cancel-malfunction-firing'
>;

export type FinalCompetitionContext = Pick<
  CompetitionStateRegistry,
  | 'requireCompetitionPhase'
  | 'requireCompetitionLane'
  | 'getLane'
  | 'assertSafetyCleared'
  | 'assertTimedCommandReadiness'
  | 'assertTimedTargetReadiness'
>;

export interface RetireFinalistInput {
  readonly competitionId: string;
  readonly laneId: string;
  readonly checkpointId: string;
  readonly rank: number;
  readonly afterShot: number;
}

export interface StartShootOffInput {
  readonly competitionId: string;
  readonly runId: string;
  readonly iteration: number;
  readonly timing: ShootOffTiming;
  readonly shotsPerLane: number;
  readonly eligibleLaneIds: readonly string[];
}

export interface StopShootOffInput {
  readonly competitionId: string;
  readonly runId: string;
  readonly iteration: number;
  readonly eligibleLaneIds: readonly string[];
}

export interface CompetitionLaneInput {
  readonly competitionId: string;
  readonly laneId: string;
}

/**
 * Final-only commands: retiring a finalist, shoot-off start and stop, and Final recovery firing. The
 * coordinator runs each command in the competition operation queue.
 */
export class FinalCompetitionCommands {
  constructor(
    private readonly commands: DirectorCommandPort,
    private readonly context: FinalCompetitionContext,
    private readonly startDelayMs: number,
  ) {}

  async retireFinalist({
    competitionId,
    laneId,
    checkpointId,
    rank,
    afterShot,
  }: RetireFinalistInput): Promise<CommandExecutionResult> {
    const competition = this.context.requireCompetitionPhase(competitionId, 'MATCH', 'retire a finalist');
    if (roundTypeOf(competition) !== 'Final') throw new Error('Only a Final competitor can be retired');
    this.context.requireCompetitionLane(competitionId, laneId);
    const command = this.commands.command('retire-finalist', { checkpointId, rank, afterShot });
    return this.commands.publishCompetitionLaneCommand(competitionId, laneId, 'retire-finalist', command);
  }

  async startShootOff({
    competitionId,
    runId,
    iteration,
    timing,
    shotsPerLane,
    eligibleLaneIds,
  }: StartShootOffInput): Promise<CommandExecutionResult> {
    const state = this.context.requireCompetitionPhase(competitionId, 'MATCH', 'start a Final shoot-off');
    if (roundTypeOf(state) !== 'Final') throw new Error('A shoot-off can only be started for a Final');
    const targetLaneIds = [...new Set(eligibleLaneIds)];
    if (targetLaneIds.length < 2) throw new Error('A shoot-off requires at least two eligible Lanes');
    targetLaneIds.forEach((laneId) => this.context.requireCompetitionLane(competitionId, laneId));
    const notReady = targetLaneIds.filter((laneId) => {
      const lane = this.context.getLane(laneId)?.competitionState;
      return lane?.competitionId !== competitionId || lane.phase !== 'SERIES_COMPLETE';
    });
    if (notReady.length > 0) {
      throw new Error(`Shoot-off Lanes are not at a completed Final series: ${notReady.join(', ')}`);
    }
    this.context.assertSafetyCleared(targetLaneIds, 'start a Final shoot-off');
    this.context.assertTimedCommandReadiness(targetLaneIds);
    if (timing.type === 'TIMED_TARGET') {
      this.context.assertTimedTargetReadiness(targetLaneIds);
      const stillActive = lanesWithActiveTimedTarget(this.context, targetLaneIds);
      if (stillActive.length > 0) {
        throw new Error(`A timed target sequence is already active on shoot-off Lane(s): ${stillActive.join(', ')}`);
      }
    }
    const earliestStartMs =
      timing.type === 'TIMED_TARGET'
        ? earliestTimedTargetLoadMs(this.context, targetLaneIds, Date.now() + this.startDelayMs)
        : Date.now() + this.startDelayMs;
    const command = this.commands.command('start-shoot-off', {
      runId,
      iteration,
      timerStartAt: new Date(earliestStartMs).toISOString(),
      ...(timing.type === 'GENERIC'
        ? { timerDurationSeconds: timing.durationSeconds }
        : {
            timedTarget: {
              programId: timing.programId,
              participantExecution: timing.participantExecution,
            },
          }),
      shotsPerLane,
      targetLaneIds,
    });
    return this.commands.publishCompetitionCommand(competitionId, 'start-shoot-off', command, targetLaneIds);
  }

  async stopShootOff({
    competitionId,
    runId,
    iteration,
    eligibleLaneIds,
  }: StopShootOffInput): Promise<CommandExecutionResult> {
    const state = this.context.requireCompetitionPhase(competitionId, 'MATCH', 'stop a Final shoot-off');
    if (roundTypeOf(state) !== 'Final') throw new Error('A shoot-off can only be stopped for a Final');
    const targetLaneIds = [...new Set(eligibleLaneIds)];
    if (targetLaneIds.length < 2) throw new Error('A shoot-off requires at least two eligible Lanes');
    targetLaneIds.forEach((laneId) => this.context.requireCompetitionLane(competitionId, laneId));
    const command = this.commands.command('stop-shoot-off', { runId, iteration, targetLaneIds });
    return this.commands.publishCompetitionCommand(competitionId, 'stop-shoot-off', command, targetLaneIds);
  }

  getFinalFiringContext({ competitionId, laneId }: CompetitionLaneInput): FinalFiringContext {
    const competition = this.context.requireCompetitionPhase(competitionId, 'MATCH', 'prepare Final recovery firing');
    if (roundTypeOf(competition) !== 'Final') throw new Error('Final recovery requires a Final competition');
    this.context.requireCompetitionLane(competitionId, laneId);
    const lane = this.context.getLane(laneId);
    const state = lane?.competitionState;
    const participantId = lane?.assignment?.athlete?.id;
    const rulePackFingerprint = competition.definitionBinding?.rulePack?.fingerprint.value;
    if (
      !state ||
      state.competitionId !== competitionId ||
      !['MATCH', 'SERIES_COMPLETE'].includes(state.phase) ||
      !state.currentStage.scored ||
      lane?.assignment?.competitionId !== competitionId ||
      !participantId ||
      !rulePackFingerprint
    )
      throw new Error('Current finalist, scored series and exact Rule Pack binding are required');
    return {
      sessionId: state.sessionId,
      participantId,
      rulePackFingerprint,
      stageIndex: state.currentStage.index,
      seriesIndex: state.currentSeries.index,
      recordedShots: state.currentSeries.shotsRecorded,
      seriesShotLimit: state.currentSeries.maxShots,
    };
  }

  async executeFinalFiring(input: FinalFiringTransportInput) {
    const { competitionId } = input.request;
    this.context.requireCompetitionLane(competitionId, input.laneId);
    if (input.request.workflow !== 'FINAL_RECOVERY') throw new Error('Final firing workflow is required');
    if (input.operation === 'START') {
      this.getFinalFiringContext({ competitionId, laneId: input.laneId });
      this.context.assertTimedCommandReadiness([input.laneId]);
      this.context.assertTimedTargetReadiness([input.laneId]);
      if (this.context.getLane(input.laneId)?.safetyState?.status !== 'CLEAR')
        throw new Error('Clear the Lane safety STOP before authorized recovery firing');
    }
    const send = <Action extends MalfunctionFiringAction>(action: Action, command: MqttCommand<Action>) =>
      this.commands.publishCompetitionLaneCommand(competitionId, input.laneId, action, command);
    let result: CommandExecutionResult;
    if (input.operation === 'START') {
      result = await send(
        'start-malfunction-firing',
        this.commands.command('start-malfunction-firing', { request: input.request }),
      );
    } else if (input.operation === 'READ') {
      result = await send(
        'read-malfunction-firing',
        this.commands.command('read-malfunction-firing', { runId: input.request.runId }),
      );
    } else {
      // Sent as built and only validated: the released payload lists runId before request, and parsing
      // would emit them in schema order.
      const cancel = this.commands.commandBase({
        runId: input.request.runId,
        request: input.request,
        ...(input.reason ? { reason: input.reason } : {}),
      });
      CancelMalfunctionFiringCommandSchema.parse(cancel);
      result = await send('cancel-malfunction-firing', cancel as MqttCommand<'cancel-malfunction-firing'>);
    }
    const response = result.lanes.find((lane) => lane.laneId === input.laneId);
    if (!result.success || response?.status !== 'done')
      throw new Error(response?.error?.message ?? 'Final firing was not acknowledged; read or retry the same run');
    return MalfunctionFiringEvidenceSchema.parse(response.data?.evidence);
  }
}
