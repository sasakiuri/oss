// SPDX-License-Identifier: MIT
import {
  ActivateSafetyStopCommandSchema,
  ClearSafetyStopCommandSchema,
  type MqttCommandActionOf,
} from '@sasakiuri/saika-protocol/commands';

import { createLaneCommandFailure, fanOutLaneCommands } from './laneCommandBatch';
import type { DirectorCommandPort } from './DirectorCommandPort';
import type { CommandBatchResult, CommandExecutionResult } from './DirectorMqttTypes';

export interface RangeSafetyContext {
  hasLane(laneId: string): boolean;
  onResult(result: CommandExecutionResult): void;
  log(message: string): void;
}

export interface SafetyStopInput {
  readonly laneIds: readonly string[];
  readonly safetyStopId: string;
  readonly reason: string;
  readonly officialName: string;
}

export interface SafetyStopClearanceInput {
  readonly laneIds: readonly string[];
  readonly safetyStopId: string;
  readonly clearanceReason: string;
  readonly officialName: string;
}

/** Competition-independent safety latches; the coordinator serializes STOP and clear operations. */
export class RangeSafetyCommands {
  constructor(
    private readonly commands: DirectorCommandPort,
    private readonly context: RangeSafetyContext,
  ) {}

  async activateSafetyStop({
    laneIds,
    safetyStopId,
    reason,
    officialName,
  }: SafetyStopInput): Promise<CommandBatchResult> {
    return fanOutLaneCommands(
      this.requireKnownLanes(laneIds),
      (laneId) => {
        const command = ActivateSafetyStopCommandSchema.parse(
          this.commands.commandBase({ safetyStopId, reason, issuedBy: officialName }),
        );
        return this.commands.publishLaneCommand(laneId, 'activate-safety-stop', command, () =>
          this.context.log(`Emergency STOP published for Lane ${laneId} (${safetyStopId})`),
        );
      },
      (laneId, error) => this.safetyCommandFailure('activate-safety-stop', laneId, error),
    );
  }

  async clearSafetyStop({
    laneIds,
    safetyStopId,
    clearanceReason,
    officialName,
  }: SafetyStopClearanceInput): Promise<CommandBatchResult> {
    return fanOutLaneCommands(
      this.requireKnownLanes(laneIds),
      (laneId) => {
        const command = ClearSafetyStopCommandSchema.parse(
          this.commands.commandBase({ safetyStopId, clearanceReason, confirmedSafe: true, issuedBy: officialName }),
        );
        return this.commands.publishLaneCommand(laneId, 'clear-safety-stop', command);
      },
      (laneId, error) => this.safetyCommandFailure('clear-safety-stop', laneId, error),
    );
  }

  private requireKnownLanes(laneIds: readonly string[]): string[] {
    const uniqueLaneIds = [...new Set(laneIds)];
    if (uniqueLaneIds.length === 0) throw new Error('A safety operation requires at least one Lane');
    const unknown = uniqueLaneIds.filter((laneId) => !this.context.hasLane(laneId));
    if (unknown.length > 0) throw new Error(`Unknown Lane(s): ${unknown.join(', ')}`);
    return uniqueLaneIds;
  }

  private safetyCommandFailure(
    action: Extract<MqttCommandActionOf<'lane'>, 'activate-safety-stop' | 'clear-safety-stop'>,
    laneId: string,
    error: unknown,
  ): CommandExecutionResult {
    const result = createLaneCommandFailure({ action, laneId, code: 'SAFETY_COMMAND_FAILED', error });
    this.context.onResult(result);
    return result;
  }
}
