import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';
import type { LaneCommandOutcome } from '@/shared/laneCommandOutcome';

import type { RangeCommandLaneOutcome } from './RangeInterruptionCommandBatch';

export interface InterruptionCommandResult {
  readonly commandId: string;
  readonly action: RangeCommandLaneOutcome['action'];
  readonly success: boolean;
  readonly lanes: readonly LaneCommandOutcome[];
}

export interface InterruptionCommandBatchResult {
  readonly commands: readonly InterruptionCommandResult[];
}

/** The Lane an interruption command addresses. */
export interface LaneInterruptionTarget {
  readonly competitionId: string;
  readonly laneId: string;
  readonly interruptionId: string;
}

/** The Lanes a range-wide interruption command addresses. */
export interface RangeInterruptionTarget {
  readonly competitionId: string;
  readonly laneIds: readonly string[];
  readonly interruptionId: string;
}

/** The official's grant for restarting a paused timer. */
export interface TimerResumeGrant {
  readonly authorizedRemainingSeconds: number;
  readonly unlimitedSightingShots: boolean;
}

/** The STOP, the timer resume with the official's grant, or the MATCH resume a Lane applies. */
export type InterruptionCommand =
  | { readonly operation: 'PAUSE' }
  | { readonly operation: 'MATCH_RESUME' }
  | ({ readonly operation: 'RESUME' } & TimerResumeGrant);

export type LaneInterruptionCommandInput = InterruptionCommand & LaneInterruptionTarget;

export type RangeInterruptionCommandInput = InterruptionCommand & RangeInterruptionTarget;

export interface IRangeInterruptionCommandTransport {
  lane(input: LaneInterruptionCommandInput): Promise<InterruptionCommandResult>;
  range(input: RangeInterruptionCommandInput): Promise<InterruptionCommandBatchResult>;
}

export const LaneInterruptionCommandToken = defineCommand<LaneInterruptionCommandInput, InterruptionCommandResult>(
  'mqtt.laneInterruptionCommand',
);

export const RangeInterruptionCommandToken = defineCommand<
  RangeInterruptionCommandInput,
  InterruptionCommandBatchResult
>('mqtt.rangeInterruptionCommand');
