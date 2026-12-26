// SPDX-License-Identifier: Apache-2.0
import { isFiringPhase } from '@/main/domain/competitionTimer';
import type {
  LaneInterruptionTarget,
  RangeInterruptionTarget,
  TimerResumeGrant,
} from '@/main/modules/range-interruptions';
import type { MqttCommandActionOf } from '@sasakiuri/saika-protocol/commands';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';

import type { CompetitionStateRegistry } from './CompetitionStateRegistry';
import { createLaneCommandFailure, fanOutLaneCommands } from './laneCommandBatch';
import type { DirectorCommandPort } from './DirectorCommandPort';
import type { CommandBatchResult, CommandExecutionResult } from './DirectorMqttTypes';

export type RangeInterruptionState = Pick<
  CompetitionStateRegistry,
  'requireCompetition' | 'requireCompetitionLane' | 'assertSafetyCleared' | 'assertTimedCommandReadiness'
>;

export interface RangeInterruptionContext {
  onResult(result: CommandExecutionResult): void;
  log(message: string): void;
}

export type LaneTimerResumeInput = LaneInterruptionTarget & TimerResumeGrant;
export type RangeTimerResumeInput = RangeInterruptionTarget & TimerResumeGrant;

/** Lane-addressed interruption commands, executed inside the shared competition queue. */
export class RangeInterruptionCommands {
  constructor(
    private readonly commands: DirectorCommandPort,
    private readonly competitions: RangeInterruptionState,
    private readonly context: RangeInterruptionContext,
    private readonly startDelayMs: number,
  ) {}

  async pauseLaneTimer({
    competitionId,
    laneId,
    interruptionId,
  }: LaneInterruptionTarget): Promise<CommandExecutionResult<'pause-timer'>> {
    const state = this.requireActiveFiringPhase(competitionId, 'pause a Lane timer');
    this.competitions.requireCompetitionLane(competitionId, laneId);
    const pausedAt = new Date().toISOString();
    const command = this.commands.command('pause-timer', { interruptionId, pausedAt });
    return this.commands.publishCompetitionLaneCommand(competitionId, laneId, command, () =>
      this.context.log(`Lane-specific STOP published for ${laneId} during ${state.phase} (${interruptionId})`),
    );
  }

  async pauseRangeTimers({ laneIds, ...input }: RangeInterruptionTarget): Promise<CommandBatchResult<'pause-timer'>> {
    return fanOutLaneCommands(
      this.requireRangeOperationLanes(input.competitionId, laneIds),
      (laneId) => this.pauseLaneTimer({ ...input, laneId }),
      (laneId, error) => this.interruptionCommandFailure('pause-timer', laneId, error),
    );
  }

  async resumeLaneTimer(input: LaneTimerResumeInput): Promise<CommandExecutionResult<'resume-timer'>> {
    return this.resumeLaneTimerNow(input);
  }

  private async resumeLaneTimerNow(
    { competitionId, laneId, interruptionId, authorizedRemainingSeconds, unlimitedSightingShots }: LaneTimerResumeInput,
    clockQualityAlreadyChecked = false,
    sharedTimerStartAt?: string,
  ): Promise<CommandExecutionResult<'resume-timer'>> {
    this.requireActiveFiringPhase(competitionId, 'resume a Lane timer');
    this.competitions.requireCompetitionLane(competitionId, laneId);
    this.competitions.assertSafetyCleared([laneId], 'resume a Lane timer');
    if (!clockQualityAlreadyChecked) this.competitions.assertTimedCommandReadiness([laneId]);
    const command = this.commands.command('resume-timer', {
      interruptionId,
      timerStartAt: sharedTimerStartAt ?? new Date(Date.now() + this.startDelayMs).toISOString(),
      authorizedRemainingSeconds,
      unlimitedSightingShots,
    });
    return this.commands.publishCompetitionLaneCommand(competitionId, laneId, command);
  }

  async resumeRangeTimers({ laneIds, ...input }: RangeTimerResumeInput): Promise<CommandBatchResult<'resume-timer'>> {
    const uniqueLaneIds = this.requireRangeOperationLanes(input.competitionId, laneIds);
    this.competitions.assertSafetyCleared(uniqueLaneIds, 'resume range timers');
    this.competitions.assertTimedCommandReadiness(uniqueLaneIds);
    const timerStartAt = new Date(Date.now() + this.startDelayMs).toISOString();
    return fanOutLaneCommands(
      uniqueLaneIds,
      (laneId) => this.resumeLaneTimerNow({ ...input, laneId }, true, timerStartAt),
      (laneId, error) => this.interruptionCommandFailure('resume-timer', laneId, error),
    );
  }

  async resumeLaneMatch({
    competitionId,
    laneId,
    interruptionId,
  }: LaneInterruptionTarget): Promise<CommandExecutionResult<'resume-match'>> {
    this.requireActiveFiringPhase(competitionId, 'resume MATCH fire on a Lane');
    this.competitions.requireCompetitionLane(competitionId, laneId);
    this.competitions.assertSafetyCleared([laneId], 'resume MATCH fire on a Lane');
    const command = this.commands.command('resume-match', { interruptionId });
    return this.commands.publishCompetitionLaneCommand(competitionId, laneId, command);
  }

  async resumeRangeMatch({ laneIds, ...input }: RangeInterruptionTarget): Promise<CommandBatchResult<'resume-match'>> {
    const uniqueLaneIds = this.requireRangeOperationLanes(input.competitionId, laneIds);
    this.competitions.assertSafetyCleared(uniqueLaneIds, 'resume MATCH fire on the range');
    return fanOutLaneCommands(
      uniqueLaneIds,
      (laneId) => this.resumeLaneMatch({ ...input, laneId }),
      (laneId, error) => this.interruptionCommandFailure('resume-match', laneId, error),
    );
  }

  private requireActiveFiringPhase(competitionId: string, operation: string): CompetitionStatePayload {
    const state = this.competitions.requireCompetition(competitionId);
    if (!isFiringPhase(state.phase)) {
      throw new Error(`Cannot ${operation} while competition ${competitionId} is in phase ${state.phase}`);
    }
    return state;
  }

  private requireRangeOperationLanes(competitionId: string, laneIds: readonly string[]): string[] {
    const uniqueLaneIds = [...new Set(laneIds)];
    if (uniqueLaneIds.length === 0) throw new Error('A range operation requires at least one Lane');
    this.requireActiveFiringPhase(competitionId, 'operate range interruption timers');
    uniqueLaneIds.forEach((laneId) => this.competitions.requireCompetitionLane(competitionId, laneId));
    return uniqueLaneIds;
  }

  private interruptionCommandFailure<
    Action extends Extract<MqttCommandActionOf<'competition-lane'>, 'pause-timer' | 'resume-timer' | 'resume-match'>,
  >(action: Action, laneId: string, error: unknown): CommandExecutionResult<Action> {
    const result = createLaneCommandFailure({ action, laneId, code: 'RANGE_COMMAND_FAILED', error });
    this.context.onResult(result);
    return result;
  }
}
