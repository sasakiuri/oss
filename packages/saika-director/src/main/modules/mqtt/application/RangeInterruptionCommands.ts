// SPDX-License-Identifier: MIT
import { isFiringPhase } from '@/main/domain/competitionTimer';
import {
  PauseTimerCommandSchema,
  ResumeMatchCommandSchema,
  ResumeTimerCommandSchema,
  type MqttCommandActionOf,
} from '@sasakiuri/saika-protocol/commands';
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

export interface LaneInterruptionInput {
  readonly competitionId: string;
  readonly laneId: string;
  readonly interruptionId: string;
}

export interface RangeInterruptionInput {
  readonly competitionId: string;
  readonly laneIds: readonly string[];
  readonly interruptionId: string;
}

/** The official's grant for restarting a paused timer. */
export interface TimerResumeGrant {
  readonly authorizedRemainingSeconds: number;
  readonly unlimitedSightingShots: boolean;
}

export type LaneTimerResumeInput = LaneInterruptionInput & TimerResumeGrant;
export type RangeTimerResumeInput = RangeInterruptionInput & TimerResumeGrant;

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
  }: LaneInterruptionInput): Promise<CommandExecutionResult> {
    const state = this.requireActiveFiringPhase(competitionId, 'pause a Lane timer');
    this.competitions.requireCompetitionLane(competitionId, laneId);
    const pausedAt = new Date().toISOString();
    const command = PauseTimerCommandSchema.parse(this.commands.commandBase({ interruptionId, pausedAt }));
    return this.commands.publishCompetitionLaneCommand(competitionId, laneId, 'pause-timer', command, () =>
      this.context.log(`Lane-specific STOP published for ${laneId} during ${state.phase} (${interruptionId})`),
    );
  }

  async pauseRangeTimers({ laneIds, ...input }: RangeInterruptionInput): Promise<CommandBatchResult> {
    return fanOutLaneCommands(
      this.requireRangeOperationLanes(input.competitionId, laneIds),
      (laneId) => this.pauseLaneTimer({ ...input, laneId }),
      (laneId, error) => this.interruptionCommandFailure('pause-timer', laneId, error),
    );
  }

  async resumeLaneTimer(input: LaneTimerResumeInput): Promise<CommandExecutionResult> {
    return this.resumeLaneTimerNow(input);
  }

  private async resumeLaneTimerNow(
    { competitionId, laneId, interruptionId, authorizedRemainingSeconds, unlimitedSightingShots }: LaneTimerResumeInput,
    clockQualityAlreadyChecked = false,
    sharedTimerStartAt?: string,
  ): Promise<CommandExecutionResult> {
    this.requireActiveFiringPhase(competitionId, 'resume a Lane timer');
    this.competitions.requireCompetitionLane(competitionId, laneId);
    this.competitions.assertSafetyCleared([laneId], 'resume a Lane timer');
    if (!clockQualityAlreadyChecked) this.competitions.assertTimedCommandReadiness([laneId]);
    const command = ResumeTimerCommandSchema.parse(
      this.commands.commandBase({
        interruptionId,
        timerStartAt: sharedTimerStartAt ?? new Date(Date.now() + this.startDelayMs).toISOString(),
        authorizedRemainingSeconds,
        unlimitedSightingShots,
      }),
    );
    return this.commands.publishCompetitionLaneCommand(competitionId, laneId, 'resume-timer', command);
  }

  async resumeRangeTimers({ laneIds, ...input }: RangeTimerResumeInput): Promise<CommandBatchResult> {
    const uniqueLaneIds = this.requireRangeOperationLanes(input.competitionId, laneIds);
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
  }: LaneInterruptionInput): Promise<CommandExecutionResult> {
    this.requireActiveFiringPhase(competitionId, 'resume MATCH fire on a Lane');
    this.competitions.requireCompetitionLane(competitionId, laneId);
    this.competitions.assertSafetyCleared([laneId], 'resume MATCH fire on a Lane');
    const command = ResumeMatchCommandSchema.parse(this.commands.commandBase({ interruptionId }));
    return this.commands.publishCompetitionLaneCommand(competitionId, laneId, 'resume-match', command);
  }

  async resumeRangeMatch({ laneIds, ...input }: RangeInterruptionInput): Promise<CommandBatchResult> {
    return fanOutLaneCommands(
      this.requireRangeOperationLanes(input.competitionId, laneIds),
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

  private interruptionCommandFailure(
    action: Extract<MqttCommandActionOf<'competition-lane'>, 'pause-timer' | 'resume-timer' | 'resume-match'>,
    laneId: string,
    error: unknown,
  ): CommandExecutionResult {
    const result = createLaneCommandFailure({ action, laneId, code: 'RANGE_COMMAND_FAILED', error });
    this.context.onResult(result);
    return result;
  }
}
